#import <dlfcn.h>
#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <sqlite3.h>
#import "Markdown.h"

@interface Desktop : NSObject <NSApplicationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply> {
    sqlite3 *db;
    NSWindow *window;
    NSVisualEffectView *effect;
    NSURL *themes, *notes;
    NSInteger lastBlur;
}
@end

@implementation Desktop
- (NSString *)openStore {
    NSString *root = NSProcessInfo.processInfo.environment[@"TASK_NOTE_HOME"] ?:
        [NSHomeDirectory() stringByAppendingPathComponent:@"Library/Application Support/Task Note"];
    NSError *err = nil;
    if (![NSFileManager.defaultManager createDirectoryAtPath:root withIntermediateDirectories:YES
            attributes:@{NSFilePosixPermissions:@0700} error:&err]) return err.localizedDescription;
    notes = [NSURL fileURLWithPath:[root stringByAppendingPathComponent:@"Notes"] isDirectory:YES];
    themes = [NSURL fileURLWithPath:[root stringByAppendingPathComponent:@"Themes"] isDirectory:YES];
    NSString *path = [root stringByAppendingPathComponent:@"board.sqlite"];
    if (sqlite3_open(path.fileSystemRepresentation,&db) != SQLITE_OK) return @(sqlite3_errmsg(db));
    sqlite3_busy_timeout(db,3000);
    NSString *schema = [NSString stringWithContentsOfFile:[NSBundle.mainBundle pathForResource:@"schema" ofType:@"sql"]
                                                encoding:NSUTF8StringEncoding error:&err];
    if (!schema) return err.localizedDescription;
    if (sqlite3_exec(db,schema.UTF8String,NULL,NULL,NULL) != SQLITE_OK) return @(sqlite3_errmsg(db));
    // Older databases and stores created by MCP only contain the active board.
    if (sqlite3_table_column_metadata(db,NULL,"board","trash",NULL,NULL,NULL,NULL,NULL) != SQLITE_OK &&
        sqlite3_exec(db,"ALTER TABLE board ADD COLUMN trash TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(trash))",
                     NULL,NULL,NULL) != SQLITE_OK) return @(sqlite3_errmsg(db));
    return nil;
}

- (NSString *)syncNotes:(NSString *)uid selected:(NSURL **)selected {
    if (sqlite3_exec(db,"BEGIN IMMEDIATE",NULL,NULL,NULL)!=SQLITE_OK) return @(sqlite3_errmsg(db));
    NSString *error = reconcileNotes(db,notes,uid,selected);
    if (!error && sqlite3_exec(db,"COMMIT",NULL,NULL,NULL)==SQLITE_OK) return nil;
    error = error ?: @(sqlite3_errmsg(db));
    sqlite3_exec(db,"ROLLBACK",NULL,NULL,NULL);
    return error;
}

- (NSDictionary *)preferences {
    NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
    BOOL oldGlass = [defaults boolForKey:@"glassTheme"];
    return [defaults dictionaryForKey:@"appearance"] ?:
        @{@"theme":@"", @"blur":oldGlass ? @70 : @0, @"transparency":oldGlass ? @52 : @0};
}

- (void)applyBlur:(NSInteger)percent {
    if (NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceTransparency) percent = 0;
    if (lastBlur == percent) return;
    lastBlur = percent;
    // AppKit exposes materials but no continuous radius. Resolve the optional
    // compositor functions at runtime and fall back to the system material.
    int (*connection)(void) = dlsym(RTLD_DEFAULT, "CGSMainConnectionID");
    int (*blurWindow)(int,int,int) = dlsym(RTLD_DEFAULT, "CGSSetWindowBackgroundBlurRadius");
    BOOL applied = connection && blurWindow &&
        blurWindow(connection(), (int)window.windowNumber, (int)percent) == 0;
    effect.hidden = applied || percent == 0;
    if (!effect.hidden) effect.alphaValue = percent / 100.0;
}

- (BOOL)ensureThemes:(NSError **)error {
    return [NSFileManager.defaultManager createDirectoryAtURL:themes withIntermediateDirectories:YES
        attributes:nil error:error];
}

- (NSDictionary *)themeList:(NSString *)selected error:(NSError **)error {
    if (![self ensureThemes:error]) return nil;
    NSArray *folders = [NSFileManager.defaultManager contentsOfDirectoryAtURL:themes
        includingPropertiesForKeys:@[NSURLIsDirectoryKey,NSURLIsSymbolicLinkKey]
        options:NSDirectoryEnumerationSkipsHiddenFiles error:error];
    if (!folders) return nil;
    NSDictionary *saved = [self preferences];
    if (![selected isKindOfClass:NSString.class]) selected = saved[@"theme"];
    NSMutableArray *names = [NSMutableArray array];
    NSString *css = @"";
    for (NSURL *folder in folders) {
        NSNumber *dir = nil, *link = nil, *regular = nil;
        if (![folder getResourceValue:&dir forKey:NSURLIsDirectoryKey error:nil] || !dir.boolValue ||
            ![folder getResourceValue:&link forKey:NSURLIsSymbolicLinkKey error:nil] || link.boolValue) continue;
        NSURL *file = [folder URLByAppendingPathComponent:@"theme.css"];
        if (![file getResourceValue:&regular forKey:NSURLIsRegularFileKey error:nil] || !regular.boolValue ||
            ![file getResourceValue:&link forKey:NSURLIsSymbolicLinkKey error:nil] || link.boolValue) continue;
        [names addObject:folder.lastPathComponent];
        if ([selected isEqual:folder.lastPathComponent])
            css = [NSString stringWithContentsOfURL:file encoding:NSUTF8StringEncoding error:nil];
    }
    [names sortUsingSelector:@selector(localizedStandardCompare:)];
    return @{@"names":names, @"css":css ?: NSNull.null, @"saved":saved};
}

- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    NSString *error = [self openStore];
    if (error) {
        NSAlert *alert = [NSAlert new];
        alert.messageText = error;
        [alert runModal];
        [NSApp terminate:nil];
        return;
    }
    NSMenu *menu = [NSMenu new], *app = [NSMenu new], *edit = [[NSMenu alloc] initWithTitle:@"编辑"];
    [app addItemWithTitle:@"退出 Task Note" action:@selector(terminate:) keyEquivalent:@"q"];
    [menu addItem:[NSMenuItem new]];
    menu.itemArray.lastObject.submenu = app;
    [edit addItemWithTitle:@"撤销" action:@selector(undo:) keyEquivalent:@"z"];
    [edit addItemWithTitle:@"剪切" action:@selector(cut:) keyEquivalent:@"x"];
    [edit addItemWithTitle:@"复制" action:@selector(copy:) keyEquivalent:@"c"];
    [edit addItemWithTitle:@"粘贴" action:@selector(paste:) keyEquivalent:@"v"];
    [edit addItemWithTitle:@"全选" action:@selector(selectAll:) keyEquivalent:@"a"];
    [menu addItem:[NSMenuItem new]];
    menu.itemArray.lastObject.submenu = edit;
    NSApp.mainMenu = menu;

    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    [config.userContentController addScriptMessageHandlerWithReply:self contentWorld:WKContentWorld.pageWorld name:@"board"];
    WKWebView *web = [[WKWebView alloc] initWithFrame:NSZeroRect configuration:config];
    web.UIDelegate = self;
    window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0,0,1080,720)
        styleMask:NSWindowStyleMaskTitled|NSWindowStyleMaskClosable|NSWindowStyleMaskResizable|NSWindowStyleMaskMiniaturizable
        backing:NSBackingStoreBuffered defer:NO];
    window.releasedWhenClosed = NO;
    window.title = @"Task Note";
    window.minSize = NSMakeSize(440,420);
    effect = [[NSVisualEffectView alloc] initWithFrame:window.contentView.bounds];
    effect.material = NSVisualEffectMaterialHUDWindow;
    effect.blendingMode = NSVisualEffectBlendingModeBehindWindow;
    effect.state = NSVisualEffectStateActive;
    effect.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    [window.contentView addSubview:effect];
    web.frame = window.contentView.bounds;
    web.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    web.underPageBackgroundColor = NSColor.clearColor;
    if ([web respondsToSelector:NSSelectorFromString(@"_setDrawsBackground:")])
        [web setValue:@NO forKey:@"drawsBackground"];
    [window.contentView addSubview:web];
    window.opaque = NO;
    window.backgroundColor = NSColor.clearColor;
    effect.hidden = YES;
    lastBlur = -1;
    [window center];
    [window setFrameAutosaveName:@"TaskNote"];
    NSURL *root = NSBundle.mainBundle.resourceURL;
    [web loadFileURL:[root URLByAppendingPathComponent:@"index.html"] allowingReadAccessToURL:root];
    [window makeKeyAndOrderFront:nil];
    [self applyBlur:[[self preferences][@"blur"] integerValue]];
    [NSApp activateIgnoringOtherApps:YES];
}

- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)sender { return YES; }
- (void)applicationWillTerminate:(NSNotification *)notification { sqlite3_close(db); }

- (void)webView:(WKWebView *)web runJavaScriptConfirmPanelWithMessage:(NSString *)text
    initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(BOOL))reply {
    NSAlert *alert = [NSAlert new];
    alert.messageText = text;
    [alert addButtonWithTitle:@"确认"];
    [alert addButtonWithTitle:@"取消"];
    [alert beginSheetModalForWindow:window completionHandler:^(NSModalResponse r){reply(r==NSAlertFirstButtonReturn);}];
}

- (void)webView:(WKWebView *)web runOpenPanelWithParameters:(WKOpenPanelParameters *)params
    initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(NSArray<NSURL *> *))reply {
    NSOpenPanel *panel = NSOpenPanel.openPanel;
    panel.allowedContentTypes = @[UTTypeJSON];
    [panel beginSheetModalForWindow:window completionHandler:^(NSModalResponse r){reply(r==NSModalResponseOK?panel.URLs:nil);}];
}

- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message
    replyHandler:(void (^)(id,NSString *))reply {
    if (!message.frameInfo.mainFrame || !message.webView.URL.fileURL || ![message.body isKindOfClass:NSDictionary.class]) {
        reply(nil,@"来源无效"); return;
    }
    NSDictionary *request = message.body;
    NSString *op = request[@"op"], *body = request[@"body"];
    if ([op isEqual:@"copyProgress"] && [body isKindOfClass:NSString.class]) {
        NSPasteboard *pasteboard = NSPasteboard.generalPasteboard;
        [pasteboard clearContents];
        BOOL copied = [pasteboard setString:body forType:NSPasteboardTypeString];
        reply(@(copied), copied ? nil : @"复制失败");
        return;
    }
    if ([op isEqual:@"picgoCheck"] || [op isEqual:@"picgoUpload"]) {
        BOOL upload = [op isEqual:@"picgoUpload"];
        NSInteger port = [request[@"port"] integerValue];
        if (port < 1 || port > 65535) { reply(nil,@"请检查 PicGo 端口"); return; }
        NSString *url = [NSString stringWithFormat:@"http://127.0.0.1:%ld/%@",
            (long)port, upload ? @"upload" : @"heartbeat"];
        NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:[NSURL URLWithString:url]];
        req.HTTPMethod = @"POST";
        req.timeoutInterval = upload ? 60 : 4;
        [req setValue:@"application/json" forHTTPHeaderField:@"Content-Type"];
        NSURL *file = nil;
        if (upload) {
            NSDictionary *types = @{@"image/png":@"png", @"image/jpeg":@"jpg",
                @"image/gif":@"gif", @"image/webp":@"webp"};
            NSString *ext = types[request[@"type"]];
            NSData *image = [body isKindOfClass:NSString.class] ?
                [[NSData alloc] initWithBase64EncodedString:body options:0] : nil;
            if (!ext || !image.length || image.length > 20*1024*1024) {
                reply(nil,@"图片格式不支持或超过 20 MB"); return;
            }
            NSString *name = [NSUUID.UUID.UUIDString stringByAppendingPathExtension:ext];
            file = [NSURL fileURLWithPath:[NSTemporaryDirectory() stringByAppendingPathComponent:name]];
            if (![image writeToURL:file options:NSDataWritingWithoutOverwriting error:nil]) {
                reply(nil,@"无法暂存图片"); return;
            }
            // PicGo reads the system clipboard for an empty list. Always specify our file.
            req.HTTPBody = [NSJSONSerialization dataWithJSONObject:@{@"list":@[file.path]} options:0 error:nil];
        } else req.HTTPBody = [@"{}" dataUsingEncoding:NSUTF8StringEncoding];
        [[NSURLSession.sharedSession dataTaskWithRequest:req completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
            if (file) [NSFileManager.defaultManager removeItemAtURL:file error:nil];
            id json = data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:nil] : nil;
            id result = [json isKindOfClass:NSDictionary.class] && [json[@"success"] isEqual:@YES] ? json[@"result"] : nil;
            NSString *value = nil;
            if (!upload && [result isEqual:@"alive"]) value = @"alive";
            if (upload && [result isKindOfClass:NSArray.class] && [result count] == 1 &&
                [result[0] isKindOfClass:NSString.class]) value = result[0];
            dispatch_async(dispatch_get_main_queue(), ^{
                if (error || ![response isKindOfClass:NSHTTPURLResponse.class] ||
                    [(NSHTTPURLResponse *)response statusCode] != 200)
                    reply(nil,@"无法连接 PicGo，请检查应用、服务开关和端口。");
                else if (!value.length) reply(nil,upload ? @"上传失败，请检查 PicGo 图床配置和日志。" : @"未检测到 PicGo 服务。");
                else reply(value,nil);
            });
        }] resume];
        return;
    }
    if ([op isEqual:@"themes"]) {
        NSError *error = nil;
        NSDictionary *list = [self themeList:request[@"theme"] error:&error];
        reply(list,error.localizedDescription);
        return;
    }
    if ([op isEqual:@"folder"]) {
        NSError *error = nil;
        if (![self ensureThemes:&error] || ![NSWorkspace.sharedWorkspace openURL:themes])
            reply(nil,error.localizedDescription ?: @"无法打开主题文件夹");
        else reply(@YES,nil);
        return;
    }
    if ([op isEqual:@"appearance"]) {
        NSInteger blur = MAX(0,MIN(100,[request[@"blur"] integerValue]));
        NSInteger transparency = MAX(0,MIN(100,[request[@"transparency"] integerValue]));
        [self applyBlur:blur];
        [NSUserDefaults.standardUserDefaults setObject:@{@"theme":request[@"theme"],
            @"blur":@(blur), @"transparency":@(transparency)} forKey:@"appearance"];
        reply(@YES,nil);
        return;
    }
    long long revision = [request[@"revision"] longLongValue];
    NSURL *selected = nil;
    NSString *syncError = [self syncNotes:request[@"id"] selected:&selected];
    if ([op isEqual:@"openNote"]) {
        if (syncError || !selected) reply(nil,syncError ?: @"找不到这篇正文");
        else if (![NSWorkspace.sharedWorkspace openURL:selected])
            reply(nil,@"无法打开文件，请在访达中为 .md 文件指定默认应用。");
        else reply(@YES,nil);
        return;
    }
    if (syncError && ![op isEqual:@"read"]) { reply(nil,syncError); return; }
    if ([op isEqual:@"export"]) {
        sqlite3_stmt *latest = NULL;
        if (sqlite3_prepare_v2(db,"SELECT body FROM board WHERE id=1",-1,&latest,NULL)!=SQLITE_OK ||
            sqlite3_step(latest)!=SQLITE_ROW) {
            sqlite3_finalize(latest); reply(nil,@"无法读取最新备份"); return;
        }
        body = @((const char *)sqlite3_column_text(latest,0));
        sqlite3_finalize(latest);
        NSSavePanel *panel = NSSavePanel.savePanel;
        panel.allowedContentTypes = @[UTTypeJSON];
        panel.nameFieldStringValue = [NSString stringWithFormat:@"task-note-%lld.json",(long long)NSDate.date.timeIntervalSince1970];
        [panel beginSheetModalForWindow:window completionHandler:^(NSModalResponse result){
            NSError *err = nil;
            if (result==NSModalResponseOK) [body writeToURL:panel.URL atomically:YES encoding:NSUTF8StringEncoding error:&err];
            reply(err?nil:@YES,err.localizedDescription);
        }];
        return;
    }
    sqlite3_stmt *stmt = NULL;
    NSString *error = nil;
    id result = nil;
    if ([op isEqual:@"read"]) {
        if (sqlite3_prepare_v2(db,"SELECT revision,body,trash FROM board WHERE id=1",-1,&stmt,NULL)==SQLITE_OK &&
            sqlite3_step(stmt)==SQLITE_ROW) {
            long long current = sqlite3_column_int64(stmt,0);
            result = current==revision ? @{} : @{@"revision":@(current),@"body":@((const char *)sqlite3_column_text(stmt,1)),
              @"trash":@((const char *)sqlite3_column_text(stmt,2))};
        }
    } else if ([op isEqual:@"write"] && [body isKindOfClass:NSString.class] && [request[@"trash"] isKindOfClass:NSString.class]) {
        // Reject stale snapshots when an agent has written since the editor opened.
        if (sqlite3_prepare_v2(db,"UPDATE board SET body=?,trash=?,revision=revision+1 WHERE id=1 AND revision=?",-1,&stmt,NULL)==SQLITE_OK) {
            sqlite3_bind_text(stmt,1,body.UTF8String,-1,SQLITE_TRANSIENT);
            sqlite3_bind_text(stmt,2,[request[@"trash"] UTF8String],-1,SQLITE_TRANSIENT);
            sqlite3_bind_int64(stmt,3,revision);
            if (sqlite3_step(stmt)==SQLITE_DONE) {
                if (sqlite3_changes(db)==1) result = @YES;
                else error = @"数据已更新。请复制未保存的内容，关闭详情后重新打开。";
            }
        }
    }
    if (!result && !error) error = @(sqlite3_errmsg(db));
    sqlite3_finalize(stmt);
    if (result && [op isEqual:@"write"]) {
        syncError = [self syncNotes:nil selected:NULL];
        result = @{};
    }
    if (result && syncError) {
        NSMutableDictionary *response = [result mutableCopy];
        response[@"warning"] = [@"Markdown 同步失败，数据库仍保留原文。" stringByAppendingString:syncError];
        result = response;
    }
    reply(result,error);
}
@end

int main(int argc, const char **argv) {
    @autoreleasepool {
        if (argc == 2 && !strcmp(argv[1],"--sync-notes")) {
            Desktop *store = [Desktop new];
            NSString *error = [store openStore] ?: [store syncNotes:nil selected:NULL];
            if (error) fprintf(stderr,"%s\n",error.UTF8String);
            return error ? 1 : 0;
        }
        NSApplication *app = NSApplication.sharedApplication;
        Desktop *delegate = [Desktop new];
        app.delegate = delegate;
        [app setActivationPolicy:NSApplicationActivationPolicyRegular];
        [app run];
    }
    return 0;
}
