#import <CommonCrypto/CommonDigest.h>

// Both the desktop app and MCP use this reconciler. The last synced digest
// distinguishes an external edit from a pending database-to-file write.
static NSString *digest(NSData *bytes) {
    unsigned char hash[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(bytes.bytes, (CC_LONG)bytes.length, hash);
    return [[NSData dataWithBytes:hash length:sizeof(hash)] base64EncodedStringWithOptions:0];
}

static NSString *noteFilename(NSString *title) {
    NSCharacterSet *invalid = [NSCharacterSet characterSetWithCharactersInString:@"/:\n\r\t"];
    NSString *name = [[title componentsSeparatedByCharactersInSet:invalid] componentsJoinedByString:@"-"];
    if (name.length > 48) name = [name substringWithRange:[name rangeOfComposedCharacterSequencesForRange:NSMakeRange(0,48)]];
    return [NSString stringWithFormat:@"%@ - %@.md", [name hasPrefix:@"."] ? [@"_" stringByAppendingString:name] : name,
            [NSUUID.UUID.UUIDString substringToIndex:12]];
}

static id readJSON(sqlite3_stmt *stmt, int col) {
    NSData *bytes = [NSData dataWithBytes:sqlite3_column_text(stmt,col) length:sqlite3_column_bytes(stmt,col)];
    return [NSJSONSerialization JSONObjectWithData:bytes options:NSJSONReadingMutableContainers error:nil];
}

static BOOL saveJSON(sqlite3 *db, const char *sql, id value) {
    NSData *bytes = [NSJSONSerialization dataWithJSONObject:value options:0 error:nil];
    sqlite3_stmt *stmt = NULL;
    if (!bytes || sqlite3_prepare_v2(db,sql,-1,&stmt,NULL)!=SQLITE_OK) return NO;
    sqlite3_bind_text(stmt,1,bytes.bytes,(int)bytes.length,SQLITE_TRANSIENT);
    BOOL ok = sqlite3_step(stmt)==SQLITE_DONE;
    sqlite3_finalize(stmt);
    return ok;
}

static NSString *reconcileNotes(sqlite3 *db, NSURL *folder, NSString *openID, NSURL **selected) {
    sqlite3_stmt *stmt = NULL;
    const char *query = "SELECT body,trash,files FROM board,markdown_index WHERE board.id=1 AND markdown_index.id=1";
    if (sqlite3_prepare_v2(db,query,-1,&stmt,NULL)!=SQLITE_OK) return @(sqlite3_errmsg(db));
    if (sqlite3_step(stmt)!=SQLITE_ROW) { sqlite3_finalize(stmt); return @"无法读取正文索引"; }
    NSArray *projects = readJSON(stmt,0), *trash = readJSON(stmt,1);
    NSMutableDictionary *index = readJSON(stmt,2);
    sqlite3_finalize(stmt);
    if (!projects || !trash || !index) return @"无法解析正文索引";

    NSFileManager *fm = NSFileManager.defaultManager;
    NSError *error = nil;
    if (![fm createDirectoryAtURL:folder withIntermediateDirectories:YES attributes:@{NSFilePosixPermissions:@0700} error:&error])
        return error.localizedDescription;
    NSMutableSet *unused = [NSMutableSet setWithArray:index.allKeys];
    for (NSDictionary *entry in trash) {
        NSDictionary *item = entry[@"item"];
        [unused removeObject:item[@"id"]];
        if (!entry[@"parent"] || entry[@"parent"] == NSNull.null)
            for (NSDictionary *task in item[@"tasks"]) [unused removeObject:task[@"id"]];
    }
    BOOL imported = NO, changed = NO;
    for (NSDictionary *project in projects) {
        for (NSMutableDictionary *item in [@[project] arrayByAddingObjectsFromArray:project[@"tasks"]]) {
            NSString *uid = item[@"id"], *text = item[@"note"];
            [unused removeObject:uid];
            NSDictionary *record = index[uid];
            NSString *name = record[@"name"] ?: noteFilename(item[@"title"]);
            NSURL *url = [folder URLByAppendingPathComponent:name];
            NSData *dbBytes = [text dataUsingEncoding:NSUTF8StringEncoding];
            NSString *base = record[@"hash"];
            NSDictionary *attrs = [fm attributesOfItemAtPath:url.path error:&error];
            if (!attrs && error.code != NSFileReadNoSuchFileError && error.code != NSFileNoSuchFileError)
                return error.localizedDescription;
            if (attrs && (![attrs[NSFileType] isEqual:NSFileTypeRegular] || !record))
                return [@"无法安全打开文件 " stringByAppendingString:name];
            NSData *disk = attrs ? [NSData dataWithContentsOfURL:url options:0 error:&error] : nil;
            if (attrs && !disk) return error.localizedDescription;
            if (disk && ![disk isEqual:dbBytes] && ![digest(disk) isEqual:base]) {
                NSString *external = [[NSString alloc] initWithData:disk encoding:NSUTF8StringEncoding];
                if (!external) return [name stringByAppendingString:@" 需要保存为 UTF-8"];
                if (![digest(dbBytes) isEqual:base]) {
                    // Keep the external version intact if both sides edited the note.
                    name = noteFilename(item[@"title"]);
                    url = [folder URLByAppendingPathComponent:name];
                    disk = nil;
                    NSLog(@"Markdown conflict: retained %@ and %@",record[@"name"],name);
                } else {
                    item[@"note"] = external;
                    item[@"updated"] = @((long long)(NSDate.date.timeIntervalSince1970*1000));
                    dbBytes = disk;
                    imported = YES;
                }
            }
            if (![disk isEqual:dbBytes]) {
                NSDataWritingOptions options = disk ? NSDataWritingAtomic : NSDataWritingWithoutOverwriting;
                if (![dbBytes writeToURL:url options:options error:&error]) return error.localizedDescription;
            }
            NSString *hash = digest(dbBytes);
            if (![hash isEqual:base] || ![name isEqual:record[@"name"]]) {
                index[uid] = @{@"name":name,@"hash":hash};
                changed = YES;
            }
            if (selected && [uid isEqual:openID]) *selected = url;
        }
    }
    // Only remove managed files whose last synced contents are still intact.
    for (NSString *uid in unused) {
        NSDictionary *record = index[uid];
        NSURL *url = [folder URLByAppendingPathComponent:record[@"name"]];
        NSData *bytes = [NSData dataWithContentsOfURL:url];
        if (bytes && [digest(bytes) isEqual:record[@"hash"]] &&
            ![fm removeItemAtURL:url error:&error]) return error.localizedDescription;
        [index removeObjectForKey:uid];
        changed = YES;
    }
    if (imported && !saveJSON(db,"UPDATE board SET body=?,revision=revision+1 WHERE id=1",projects)) return @(sqlite3_errmsg(db));
    if (changed && !saveJSON(db,"UPDATE markdown_index SET files=? WHERE id=1",index)) return @(sqlite3_errmsg(db));
    return nil;
}
