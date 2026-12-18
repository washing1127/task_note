#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>

@interface Preview : NSObject <NSApplicationDelegate,WKUIDelegate>
@property(strong) NSWindow *window;
@end
@implementation Preview
- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    NSMenu *bar = [NSMenu new], *app = [NSMenu new], *edit = [[NSMenu alloc] initWithTitle:@"编辑"];
    [app addItemWithTitle:@"退出预览" action:@selector(terminate:) keyEquivalent:@"q"];
    [bar addItem:[NSMenuItem new]]; bar.itemArray.lastObject.submenu = app;
    [edit addItemWithTitle:@"撤销" action:@selector(undo:) keyEquivalent:@"z"];
    [edit addItemWithTitle:@"剪切" action:@selector(cut:) keyEquivalent:@"x"];
    [edit addItemWithTitle:@"复制" action:@selector(copy:) keyEquivalent:@"c"];
    [edit addItemWithTitle:@"粘贴" action:@selector(paste:) keyEquivalent:@"v"];
    [edit addItemWithTitle:@"全选" action:@selector(selectAll:) keyEquivalent:@"a"];
    [bar addItem:[NSMenuItem new]]; bar.itemArray.lastObject.submenu = edit;
    NSApp.mainMenu = bar;
    NSWindow *w = [[NSWindow alloc] initWithContentRect:NSMakeRect(0,0,1080,794)
        styleMask:NSWindowStyleMaskTitled|NSWindowStyleMaskClosable|NSWindowStyleMaskResizable|NSWindowStyleMaskMiniaturizable|NSWindowStyleMaskFullSizeContentView
        backing:NSBackingStoreBuffered defer:NO];
    self.window=w;
    w.releasedWhenClosed=NO;
    w.title=@"Task Note   ·   玻璃预览";
    w.appearance=[NSAppearance appearanceNamed:NSAppearanceNameDarkAqua];
    w.minSize=NSMakeSize(480,440);
    w.titlebarAppearsTransparent=YES;
    w.opaque=NO;
    w.backgroundColor=NSColor.clearColor;
    NSVisualEffectView *effect=[[NSVisualEffectView alloc] initWithFrame:w.contentView.bounds];
    effect.material=NSVisualEffectMaterialHUDWindow;
    effect.blendingMode=NSVisualEffectBlendingModeBehindWindow;
    effect.state=NSVisualEffectStateActive;
    w.contentView=effect;
    WKWebViewConfiguration *config=[WKWebViewConfiguration new];
    config.websiteDataStore=[WKWebsiteDataStore nonPersistentDataStore];
    WKWebView *web=[[WKWebView alloc] initWithFrame:effect.bounds configuration:config];
    web.UIDelegate=self;
    web.autoresizingMask=NSViewWidthSizable|NSViewHeightSizable;
    web.underPageBackgroundColor=NSColor.clearColor;
    if([web respondsToSelector:NSSelectorFromString(@"_setDrawsBackground:")]) [web setValue:@NO forKey:@"drawsBackground"];
    [effect addSubview:web];
    NSURL *root=NSBundle.mainBundle.resourceURL;
    [web loadFileURL:[root URLByAppendingPathComponent:@"index.html"] allowingReadAccessToURL:root];
    [w center];
    [w makeKeyAndOrderFront:nil];
    [NSApp activateIgnoringOtherApps:YES];
}
- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)sender {return YES;}
- (void)webView:(WKWebView *)web runJavaScriptConfirmPanelWithMessage:(NSString *)text initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(BOOL))reply {
    NSAlert *alert=[NSAlert new];alert.messageText=text;
    [alert addButtonWithTitle:@"确定"];[alert addButtonWithTitle:@"取消"];
    [alert beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse r){reply(r==NSAlertFirstButtonReturn);}];
}
@end
int main(void){@autoreleasepool{
    NSApplication *app=NSApplication.sharedApplication;
    Preview *delegate=[Preview new];app.delegate=delegate;
    [app setActivationPolicy:NSApplicationActivationPolicyRegular];
    [app run];
}return 0;}
