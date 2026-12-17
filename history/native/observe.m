// Independent AppKit integration test. Link with each client's release-mode core.
// The host window stays off screen. Only the network peer is substituted.
// No private user preferences, public server, accounts or release-app control.
#import "../../clients/support/window.h"
#import <mach-o/loader.h>
#import <libproc.h>
#import <sys/socket.h>
#ifdef APRON_CALLBACK_CHECK
#import <netinet/in.h>
#import <unistd.h>
// Keep this loopback-only exercise separate from every network-denied generated-core test.
char *apron_event(const char *s) { return strdup("{}"); }
void apron_free(char *s) { free(s); }
int apron_triage(void) { return 1; }
#endif

static void failure(int line) { fprintf(stderr,"Observation failed at line %d\n",line); abort(); }
static NSMutableArray *fetches;
@interface FetchAudit : NSURLProtocol
@end
@implementation FetchAudit
+ (BOOL)canInitWithRequest:(NSURLRequest *)request {
    if (![@[@"http", @"https"] containsObject:request.URL.scheme.lowercaseString]) return NO;
    @synchronized(fetches) { [fetches addObject:request.URL.host ?: @"unknown"]; }
    return YES;
}
+ (NSURLRequest *)canonicalRequestForRequest:(NSURLRequest *)request { return request; }
- (void)startLoading { [self.client URLProtocol:self didFailWithError:[NSError errorWithDomain:NSURLErrorDomain code:NSURLErrorCancelled userInfo:nil]]; }
- (void)stopLoading {}
@end
// A second check alongside the sandbox. Fail closed if inspection fails.
static NSArray *networkSockets(void) {
    struct proc_fdinfo fds[2048];
    int size=proc_pidinfo(getpid(),PROC_PIDLISTFDS,0,fds,sizeof(fds));
    if (size<=0 || size>=sizeof(fds)) failure(__LINE__);
    NSMutableArray *sockets=[NSMutableArray new];
    for(int i=0;i<size/sizeof(fds[0]);i++) {
        if (fds[i].proc_fdtype!=PROX_FDTYPE_SOCKET) continue;
        struct socket_fdinfo info;
        if(proc_pidfdinfo(getpid(),fds[i].proc_fd,PROC_PIDFDSOCKETINFO,&info,sizeof(info))!=sizeof(info)) failure(__LINE__);
        if (info.psi.soi_family==AF_INET || info.psi.soi_family==AF_INET6) [sockets addObject:@(fds[i].proc_fd)];
    }
    return sockets;
}

@interface Peer : NSObject
@property(nonatomic,strong) NSMutableArray *writes;
@end
@implementation Peer
- (instancetype)init { if ((self=[super init])) _writes=[NSMutableArray new]; return self; }
- (void)sendMessage:(NSURLSessionWebSocketMessage *)message completionHandler:(void (^)(NSError *))complete {
    [_writes addObject:decode([message.string dataUsingEncoding:NSUTF8StringEncoding])]; complete(nil);
}
- (void)cancelWithCloseCode:(NSInteger)code reason:(NSData *)reason {}
@end
static NSArray *drain(Peer *p) { NSArray *out=p.writes.copy; [p.writes removeAllObjects]; return out; }
static NSArray *features(void) {return @[@"rooms",@"history",@"edit",@"reactions"];}
static NSDictionary *advertise(NSArray *caps) {return @{@"method":@"server",@"params":@{@"apron":@11,@"auth":@[@"guest"],@"capabilities":caps}};}
static NSDictionary *success(NSDictionary *out,NSDictionary *result) {return @{@"id":out[@"id"]?:@"",@"result":result};}
static NSDictionary *message(NSString *rid,NSString *mid,NSString *user,NSString *text) {
    return @{@"method":@"message",@"params":@{@"room_id":rid,@"message_id":mid,@"log_id":mid,
        @"from":@{@"user_id":user,@"name":@"Ada"},@"body":@{@"text":text}}};
}
static NSArray *ids(NSArray *rows) {
    NSMutableArray *result=[NSMutableArray new];
    for (NSDictionary *m in rows) [result addObject:[NSString stringWithFormat:@"%@/%@",m[@"room_id"],m[@"message_id"]]];
    return result;
}
static NSArray *contents(NSString *s) { return s.length ? @[s] : @[]; }
static NSDictionary *first(NSArray *frames,NSString *method) {
    for (NSDictionary *f in frames) if([f[@"method"] isEqual:method]) return f;
    return @{};
}
static NSString *testProfile;

// Drive the offscreen window's actual event handler. Audit every input reaching it.
@interface InputWindow : ApronWindow
@property(nonatomic,strong) NSMutableArray *keys, *pointer;
@end
@implementation InputWindow
- (void)sendEvent:(NSEvent *)event {
    if (event.type==NSEventTypeKeyDown) {
        NSString *s=event.charactersIgnoringModifiers;
        [self.keys addObject:[s isEqual:@"\r"]?@"Return":[s isEqual:@"\033"]?@"Escape":s];
    } else if (event.type!=NSEventTypeKeyUp && event.type!=NSEventTypeFlagsChanged) {
        [self.pointer addObject:@(event.type)];
    }
    [super sendEvent:event];
}
@end

@interface Observation : Client
@property(nonatomic,strong) NSURL *page;
@property(nonatomic,copy) ASWebAuthenticationSessionCompletionHandler finish;
@end

@implementation Observation
- (Class)windowClass { return InputWindow.class; }
- (void)snapshot:(NSString *)path {
    NSView *view=window.contentView;
    [view layoutSubtreeIfNeeded]; [table layoutSubtreeIfNeeded];
    [view displayIfNeeded];
    NSBitmapImageRep *rep=[view bitmapImageRepForCachingDisplayInRect:view.bounds];
    [NSGraphicsContext saveGraphicsState];
    NSGraphicsContext.currentContext=[NSGraphicsContext graphicsContextWithBitmapImageRep:rep];
    [window.effectiveAppearance performAsCurrentDrawingAppearance:^{
        [NSColor.windowBackgroundColor setFill]; NSRectFill(view.bounds);
        [view displayRectIgnoringOpacity:view.bounds inContext:NSGraphicsContext.currentContext];
    }];
    [NSGraphicsContext restoreGraphicsState];
    NSData *bytes=[rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
    if (![bytes writeToFile:path options:NSDataWritingWithoutOverwriting error:nil]) failure(__LINE__);
}
- (void)preview:(NSString *)prefix {
    address.stringValue=@""; handle.stringValue=@"Ada";
    window.appearance=[NSAppearance appearanceNamed:NSAppearanceNameDarkAqua];
    [self snapshot:[prefix stringByAppendingString:@"-welcome.png"]];
    Peer *peer=[self attach:@"workspace"]; [self auth:peer features:features()];
    NSArray *names=@[@"Test Kitchen",@"Coffee break",@"Build notes",@"Introductions",@"Ideas"];
    NSArray *keys=@[@"general",@"coffee",@"build",@"intro",@"ideas"];
    NSMutableArray *rooms=[NSMutableArray new];
    for (NSUInteger i=0;i<5;i++) [rooms addObject:@{@"room_id":keys[i],@"title":names[i],@"members":@[@{@"user_id":@"mia",@"name":@"Mia"},@{@"user_id":@"jin",@"name":@"Jin"},@{@"user_id":@"leo",@"name":@"Leo"}]}];
    [self consume:success(first(drain(peer),@"room_list"),@{@"joined":rooms})];
    NSArray *posts=@[
        @[@"Mia",@"Morning! Who’s trying the new desktop builds today?",@"general"],
        @[@"Leo",@"I’ve got the Mac ready. Starting with room switching.",@"build"],
        @[@"Jin",@"I’ll take the inbox. Can we test threading across rooms too?",@"ideas"],
        @[@"Mia",@"Sure. I left a few notes in Build notes. ☕️",@"coffee"],
        @[@"Leo",@"The draft stayed right where I left it. Nice!",@"general"],
        @[@"Jin",@"One more thing to try — what happens after reconnecting?",@"general"]];
    int i=0;
    for (NSArray *post in posts) {
        NSString *mid=[@(1797350400000LL+60000*i) stringValue];
        NSMutableDictionary *params=[message(apron_triage()?post[2]:@"general",mid,[post[0] lowercaseString],post[1])[@"params"] mutableCopy];
        params[@"from"]=@{@"user_id":[post[0] lowercaseString],@"name":post[0]};
        if(i==2) params[@"reply_to"]=@{@"message_id":@"1797350400000"};
        if(i==4) params[@"reactions"]=@[@{@"emoji":@"🎉",@"user_ids":@[@"mia",@"jin"]}];
        [self consume:@{@"method":@"message",@"params":params}]; i++;
    }
    [window makeFirstResponder:table];
    [self snapshot:[prefix stringByAppendingString:@".png"]];
    // Keep the real launch state in the first snapshot. The other samples
    // show the fictional conversation after opting out of private preview.
    if (privacy.state==NSControlStateValueOn) [privacy performClick:nil];
    for (NSString *size in @[@"full",@"compact"]) {
        [window setContentSize:[size isEqual:@"full"]?NSMakeSize(1036,708):NSMakeSize(770,536)];
        [self layout:nil];
        for (NSString *theme in @[@"light",@"dark"]) {
            window.appearance=[NSAppearance appearanceNamed:[theme isEqual:@"light"]?NSAppearanceNameAqua:NSAppearanceNameDarkAqua];
            [self snapshot:[NSString stringWithFormat:@"%@-%@-%@.png",prefix,size,theme]];
        }
    }
    [window setContentSize:NSMakeSize(1036,708)];
    [self layout:nil];
    if (workflow.count) {
        NSArray *examples=@[
            @[@"Mia",[NSString stringWithFormat:@"Can someone check this %@?",workflow[@"first"]],@"general"],
            @[@"Jin",[NSString stringWithFormat:@"I have an update about the %@.",workflow[@"second"]],@"build"],
            @[@"Leo",[NSString stringWithFormat:@"I’ll bring the %@ notes to our next call.",workflow[@"first"]],@"ideas"]];
        for (NSArray *post in examples) {
            NSString *mid=[@(1797350830000LL+60000*i++) stringValue];
            NSString *user=[post[0] lowercaseString];
            NSMutableDictionary *params=[message(apron_triage()?post[2]:@"general",mid,user,post[1])[@"params"] mutableCopy];
            params[@"from"]=@{@"user_id":user,@"name":post[0]};
            [self consume:@{@"method":@"message",@"params":params}];
        }
        [self key:@"f"]; [self selectFirst]; [self key:@"t"];
        [self snapshot:[prefix stringByAppendingString:@"-custom.png"]];
        [self key:@"\033"]; [self key:@"f"];
    }
    [self selectFirst];
    [self key:@"r"]; [self type:@"I can test that next."];
    [window setContentSize:NSMakeSize(770,536)]; [self layout:nil];
    window.appearance=[NSAppearance appearanceNamed:NSAppearanceNameAqua];
    [self snapshot:[prefix stringByAppendingString:@"-reply.png"]];
    [self forget:nil];
}

- (void)key:(NSString *)chars {
    NSDictionary *codes=@{@"/":@44,@"j":@38,@"k":@40,@"d":@2,@"r":@15,@"t":@17,@"f":@3,@"o":@31,@"\r":@36,@"\033":@53};
    NSEvent *e=[NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint modifierFlags:0
        timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:window.windowNumber context:nil
        characters:chars charactersIgnoringModifiers:chars isARepeat:NO keyCode:[codes[chars] unsignedShortValue]];
    [window sendEvent:e];
}
- (void)openSocket {
    // Intercept at the WebSocket boundary and preserve the actual encoded requests.
    socket=(NSURLSessionWebSocketTask *)[Peer new]; connected=YES;
    [pending removeAllObjects]; [recovering removeAllObjects]; [buffered removeAllObjects];
    [self controls];
}
- (Peer *)attach:(NSString *)path {
    [self disconnect];
    address.stringValue=[NSString stringWithFormat:@"wss://%@.invalid/%@",path,testProfile];
    handle.stringValue=@"Ada"; [self toggle:nil]; return (Peer *)socket;
}
- (NSArray *)auth:(Peer *)peer features:(NSArray *)features {
    [self consume:advertise(features)];
    NSArray *writes=drain(peer);
    [self consume:success(first(writes,@"auth"),@{@"you":@{@"user_id":@"guest_1",@"name":@"Ada"}})];
    return writes;
}
- (void)normalRoom {
    if (inbox) { [picker selectItemAtIndex:1]; [self switchRoom:picker]; }
}
- (void)type:(NSString *)s {
    composer.stringValue=s; [self controlTextDidChange:[NSNotification notificationWithName:NSControlTextDidChangeNotification object:composer]];
}
- (void)submit:(NSString *)s {
    [self type:s]; [self send:send];
}
- (void)selectFirst {
    [table selectRowIndexes:[NSIndexSet indexSetWithIndex:0] byExtendingSelection:NO]; [self controls];
}
- (NSArray *)rowIDs { return [rows valueForKey:@"message_id"]; }
- (NSString *)cursor {return ids(@[[self selected]]).firstObject;}
- (NSDictionary *)nativeWithServerFocus:(BOOL)serverFocus {
    NSMutableArray *focus=[NSMutableArray new];
    if (serverFocus) [focus addObject:@"servers"];
    NSArray *names=@[@"rooms",@"timeline",@"composer"];
    NSArray *views=@[picker,table,composer];
    for (NSInteger i=0;i<views.count;i++) {
        NSView *v=views[i];
        if ([window makeFirstResponder:v] && (window.firstResponder==v ||
            ([v isKindOfClass:NSTextField.class] && [(NSTextField *)v currentEditor]==window.firstResponder))) [focus addObject:names[i]];
    }
    NSMutableArray *roles=[NSMutableArray new];
    for (NSView *v in [window.contentView subviews]) {
        if (v.hidden) continue;
        if (v.accessibilityRole) [roles addObject:v.accessibilityRole];
        if ([v isKindOfClass:NSControl.class]) {
            NSCell *cell=[(NSControl *)v cell];
            if (cell.accessibilityRole) [roles addObject:cell.accessibilityRole];
        }
    }
    if (table.accessibilityRole) [roles addObject:table.accessibilityRole];
    NSMutableArray *images=[NSMutableArray new];
    for (uint32_t i=0;i<_dyld_image_count();i++) [images addObject:[NSString stringWithUTF8String:_dyld_get_image_name(i)].lastPathComponent];
    return @{@"windows":@[@{@"role":window.accessibilityRole,@"children":roles}],@"images":images,@"focus":focus,
        @"executable":_dyld_get_image_header(0)->magic==MH_MAGIC_64?@"Mach-O":@"other"};
}
- (NSDictionary *)session {
    NSMutableDictionary *seen=[NSMutableDictionary new];
    [self disconnect];
    BOOL serverFocus=[window makeFirstResponder:address] && address.currentEditor && address.currentEditor==window.firstResponder;
    Peer *p=[self attach:@"core"];
    [self normalRoom];
    seen[@"native"]=[[self nativeWithServerFocus:serverFocus] mutableCopy];
    NSArray *before=drain(p), *auth=[self auth:p features:@[]];
    [self normalRoom]; [self submit:@"Hello"];
    NSDictionary *out=first(drain(p),@"message");
    seen[@"send"]=out;
    NSDictionary *live=message(@"general",@"101",@"guest_1",@"Hello");
    [self consume:live]; [self consume:success(out,@{@"message_id":@"101"})];
    NSArray *broadcast=[self rowIDs];
    [self closeSocket]; [self openSocket]; p=(Peer *)socket;
    NSArray *again=[self auth:p features:@[]];
    seen[@"signIn"]=@{@"beforeServer":before,@"untilYou":auth,@"reconnect":again};
    p=[self attach:@"second"];
    [self auth:p features:@[]]; [self normalRoom]; [self submit:@"Hello"];
    out=first(drain(p),@"message");
    [self consume:success(out,@{@"message_id":@"101"})]; [self consume:live];
    seen[@"delivery"]=@{@"broadcastFirst":broadcast,@"replyFirst":[self rowIDs],@"pending":pending.allKeys,@"room":str([rows.firstObject objectForKey:@"room_id"])};
    [self consume:advertise(features())]; [self selectFirst];
    NSArray *rich=caps;
    [self edit:nil]; [self submit:@"Edited"];
    NSDictionary *editFrame=first(drain(p),@"message");
    [self consume:success(editFrame,@{@"message_id":@"101"})]; [self selectFirst]; [self react:nil];
    seen[@"mutations"]=@{@"edit":editFrame,@"reactions":first(drain(p),@"reactions")};
    [self consume:advertise(@[])];
    seen[@"capabilities"]=@{@"rich":rich,@"core":caps,@"retained":[self rowIDs]};
    [self submit:@"first"]; NSDictionary *a=first(drain(p),@"message");
    [self submit:@"retry me"]; NSDictionary *b=first(drain(p),@"message");
    [self consume:@{@"id":b[@"id"] ?: @"",@"error":@{@"code":@(-32002),@"message":@"Too Many Requests",@"data":@{@"retry_after":@30}}}];
    NSString *f=(!pending[str(b[@"id"])] && pending[str(a[@"id"])] && [status.stringValue containsString:@"failed"])?@"b":@"unknown";
    [self consume:success(a,@{@"message_id":@"104"})];
    NSString *ack=(!pending[str(a[@"id"])] && [status.stringValue isEqual:@"Delivered"])?@"a":@"unknown";
    [self send:nil];
    seen[@"errors"]=@{@"retainedDraft":composer.stringValue,@"failedId":f,@"deliveredId":ack,
        @"retryAfter":@(lround(blockedUntil-NSDate.date.timeIntervalSince1970)),@"prematureWrites":drain(p)};
    p=[self attach:@"safety"]; [self auth:p features:@[]]; [self normalRoom];
    [self consume:message(@"general",@"105",@"a",@"<b>literal</b>")];
    [self consume:@{@"method":@"message",@"params":@{@"room_id":@"general",@"message_id":@"106",@"log_id":@"106",
        @"from":@{@"name":@"Ada",@"user_id":@"b"},@"body":@{@"text":@"test",@"embeds":@[@{@"url":@"https://blocked.invalid/file"}]}}}];
    NSMutableArray *labels=[NSMutableArray new]; BOOL literal=NO, fallback=NO;
    for (NSInteger i=0;i<rows.count;i++) {
        NSTextField *field=(NSTextField *)[self tableView:table viewForTableColumn:table.tableColumns.firstObject row:i];
        NSString *label=[[field.stringValue componentsSeparatedByString:@"\n"].firstObject componentsSeparatedByString:@"·"].lastObject;
        [labels addObject:[label stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet]];
        literal|=[field.stringValue containsString:@"<b>literal</b>"];
        fallback|=[field.stringValue containsString:@"[Unsupported attachment]"];
    }
    seen[@"rendering"]=[@{@"labels":labels,@"rawHtmlNodes":literal?@[]:@[@"unexpected formatting"],@"unsupportedEmbed":fallback?@"fallback":@"missing"} mutableCopy];
    p=[self attach:@"room-labels"]; [self auth:p features:features()];
    [self consume:success(first(drain(p),@"room_list"),@{@"joined":@[@{@"room_id":@"general",@"title":@"Lobby"}],
        @"not_joined":@[@{@"room_id":@"991",@"title":@"Kitchen"},@{@"room_id":@"992",@"title":@"Kitchen"}]})];
    NSMenuItem *choice=[picker itemWithTitle:@"# Kitchen · 992"];
    if (![choice.representedObject isEqual:@"992"] || ![picker itemWithTitle:@"# Lobby"] || ![picker itemWithTitle:@"# Kitchen · 991"]) failure(__LINE__);
    [picker selectItem:choice]; [self switchRoom:nil]; [membership performClick:nil];
    if (![first(drain(p),@"room_join")[@"params"][@"room_id"] isEqual:@"992"]) failure(__LINE__);
    [picker selectItemWithTitle:@"# Lobby"]; [self switchRoom:nil];
    [self consume:@{@"method":@"message",@"params":@{@"room_id":@"general",@"message_id":@"110",@"log_id":@"110",
        @"from":@{@"user_id":@"guest_9"},@"body":@{@"text":@"hello"}}}];
    NSTextField *bubble=(NSTextField *)[self tableView:table viewForTableColumn:table.tableColumns.firstObject row:0];
    if ([bubble.stringValue componentsSeparatedByString:@"guest_9"].count!=2) failure(__LINE__);
    [privacy performClick:nil];
    if ([picker.titleOfSelectedItem containsString:@"Lobby"] || [context.stringValue containsString:@"Lobby"]) failure(__LINE__);
    [privacy performClick:nil];
    return seen;
}
- (NSDictionary *)recover {
    Peer *p=[self attach:@"recovery"];
    [self auth:p features:features()]; [self normalRoom];
    NSDictionary *request=first(drain(p),@"room_list");
    [self consume:success(request,@{@"joined":@[@{@"room_id":@"general",@"latest_log_id":@"9",@"history_log_id":@"1"}]})];
    [self consume:success(first(drain(p),@"history"),@{@"latest_log_id":@"9",@"more":@NO})];
    [self closeSocket]; [self openSocket]; p=(Peer *)socket; [self auth:p features:features()];
    [self consume:success(first(drain(p),@"room_list"),@{@"joined":@[@{@"room_id":@"general",@"latest_log_id":@"13",@"history_log_id":@"1"}]})];
    NSDictionary *history=first(drain(p),@"history");
    [self consume:message(@"general",@"15",@"other",@"live")];
    NSString *head=str(checkpoints[@"general"]);
    BOOL held=![[self rowIDs] containsObject:@"15"];
    [self consume:success(history,@{@"more":@YES,@"last_log_id":@"11",@"latest_log_id":@"13"})];
    NSDictionary *page=first(drain(p),@"history");
    if(![str(page[@"params"][@"after"]) isEqual:@"12"] || ![checkpoints[@"general"] isEqual:head]) held=NO;
    [self consume:success(page,@{@"more":@NO,@"latest_log_id":@"13"})];
    return @{@"history":history,@"pendingHead":held?head:@"premature",@"committedHead":str(checkpoints[@"general"]),@"live":[self rowIDs]};
}
- (NSDictionary *)draft:(BOOL)restart {
    Peer *p=[self attach:@"draft"];
    [self auth:p features:@[]]; [self normalRoom];
    if(restart){
        NSString *after=composer.stringValue;
        [self attach:@"different"]; [self normalRoom]; NSArray *other=contents(composer.stringValue);
        [self attach:@"draft"]; [self forget:nil]; [self attach:@"draft"]; [self normalRoom];
        return @{@"afterRestart":after,@"otherServer":other,@"afterForget":contents(composer.stringValue)};
    }
    [self consume:message(@"ops",@"201",@"other",@"test")];
    [self type:@"unsent"];
    for (NSString *rid in @[@"ops",@"general"]) {
        [picker selectItemWithTitle:[@"# " stringByAppendingString:rid]]; [self switchRoom:nil];
        if (![room isEqual:rid]) return @{@"roomDraft":@"failed to select room"};
    }
    return @{@"roomDraft":composer.stringValue};
}
#ifdef APRON_FACTORY_OBSERVE
// No build flags or requested values are passed to this observer.
- (NSDictionary *)presentation {
    BOOL initiallyPrivate=privacy.state==NSControlStateValueOn;
    Peer *peer=[self attach:@"display-test"];
    [self auth:peer features:@[@"reactions"]]; drain(peer);
    [self consume:message(@"general",@"602",@"reader",@"Birch orchard")];
    [self selectFirst];
    if (rows.count!=1 || initiallyPrivate!=(privacy.state==NSControlStateValueOn)) failure(__LINE__);
    NSTextField *cell=(NSTextField *)[self tableView:table viewForTableColumn:table.tableColumns.firstObject row:0];
    if (initiallyPrivate) {
        if ([cell.stringValue containsString:@"Birch"] || ![cell.stringValue containsString:@"Content hidden"] ||
            send.enabled || reply.enabled || search.enabled || react.enabled || !react.hidden) failure(__LINE__);
        [self react:react];
        if (drain(peer).count) failure(__LINE__);
        [window makeFirstResponder:table]; [self key:@"/"];
        if (search.currentEditor) failure(__LINE__);
        [privacy performClick:nil];
        cell=(NSTextField *)[self tableView:table viewForTableColumn:table.tableColumns.firstObject row:0];
    }
    for (NSValue *size in @[[NSValue valueWithSize:NSMakeSize(770,536)],[NSValue valueWithSize:NSMakeSize(1036,708)]]) {
        [window setContentSize:size.sizeValue]; [self layout:nil]; [self verifySpacing];
    }
    NSAttributedString *text=cell.attributedStringValue;
    NSRange sample=[text.string rangeOfString:@"Birch orchard"];
    if (sample.location==NSNotFound || !search.enabled) failure(__LINE__);
    NSFont *body=[text attribute:NSFontAttributeName atIndex:sample.location effectiveRange:NULL];
    if (!body || body.pointSize!=composer.font.pointSize) failure(__LINE__);
    [window makeFirstResponder:table];
    [self key:@"/"];
    BOOL slash=search.currentEditor && window.firstResponder==search.currentEditor;
    if (slash!=[search.placeholderString containsString:@"/"]) failure(__LINE__);
    if (!slash && window.firstResponder!=table) failure(__LINE__);
    [window makeFirstResponder:table]; [self selectFirst]; [self key:@"r"];
    if (!composer.currentEditor || composer.currentEditor!=window.firstResponder) failure(__LINE__);
    [self key:@"/"];
    if (![composer.stringValue isEqual:@"/"] || search.currentEditor || drain(peer).count) failure(__LINE__);
    [self key:@""];
    NSColor *ink=[send.bezelColor colorUsingColorSpace:NSColorSpace.sRGBColorSpace];
    if (!ink) failure(__LINE__);
    NSArray *rgb=@[@(lround(ink.redComponent*1000)),@(lround(ink.greenComponent*1000)),@(lround(ink.blueComponent*1000))];
    [self forget:nil];
    return @{@"privateOnLaunch":@(initiallyPrivate),@"slashSearch":@(slash),@"messageSize":@(body.pointSize),@"accentRGB":rgb};
}
#endif

- (BOOL)customSession {
    if (!workflow.count) return NO;
    Peer *p=[self attach:@"filter"];
    [self auth:p features:@[]]; drain(p);
    [self consume:message(@"general",@"701",@"a",str(workflow[@"first"]).uppercaseString)];
    [self consume:message(@"general",@"702",@"b",@"123456")];
    [self consume:message(@"general",@"703",@"c",str(workflow[@"second"]))];
    [window makeFirstResponder:table]; [self key:@"f"];
    if (![self.rowIDs isEqual:@[@"701",@"703"]]) failure(__LINE__);
    [self selectFirst];
    [self key:@"t"];
    if (![composer.stringValue isEqual:workflow[@"draft"]] || ![target isEqual:@"701"] || ![mode isEqual:@"Reply"]) failure(__LINE__);
    [self type:@"An edited draft"]; [self key:@"\033"]; [self key:@"t"];
    if (![composer.stringValue isEqual:@"An edited draft"] || drain(p).count) failure(__LINE__);
    [self key:@"\033"];
    [window makeFirstResponder:table]; [self key:@"f"];
    if (rows.count!=3) failure(__LINE__);
    [self forget:nil]; return YES;
}

// Replace the system browser, never the app's protocol or callback handling.
- (BOOL)presentLogin:(NSURL *)url completion:(ASWebAuthenticationSessionCompletionHandler)completion {
    self.page=url; self.finish=completion;
    return YES;
}
- (NSDictionary *)accountBanner {
    return @{@"method":@"server",@"params":@{@"apron":@11,@"auth":@[@"external",@"token",@"guest"],
             @"capabilities":@[@"ext:permissions",@"rooms",@"reactions",@"edit"]}};
}
- (NSDictionary *)startAccount:(NSString *)page {
    self.page=nil; self.finish=nil;
    if (signIn.hidden || !signIn.enabled || NSIntersectsRect(connect.frame,signIn.frame) ||
        (!connected && (NSIntersectsRect(address.frame,signIn.frame) || NSIntersectsRect(alternate.frame,signIn.frame)))) failure(__LINE__);
    [signIn performClick:nil];
    Peer *p=(Peer *)socket;
    [self consume:[self accountBanner]];
    NSArray *writes=drain(p);
    NSDictionary *auth=first(writes,@"auth");
    if (writes.count!=1 || ![auth[@"params"] isEqual:@{@"scheme":@"external"}]) failure(__LINE__);
    [self consume:success(auth,@{@"external":@{@"url":page}})];
    if (socket || drain(p).count) failure(__LINE__);
    NSMutableDictionary *args=[NSMutableDictionary new];
    if (self.page) {
        NSURLComponents *u=[NSURLComponents componentsWithURL:self.page resolvingAgainstBaseURL:NO];
        for (NSURLQueryItem *item in u.queryItems) args[item.name]=item.value;
        if (![args[@"response_type"] isEqual:@"code"] || ![args[@"scope"] isEqual:@"basic"] ||
            ![args[@"code_challenge_method"] isEqual:@"S256"] || [args[@"state"] length]!=43 ||
            ![args[@"resource"] isEqual:@"https://accounts.invalid"] ||
            ![args[@"redirect_uri"] isEqual:@"local.smithers.apron.relay:/signed-in"] ||
            args[@"code_verifier"] || !self.finish) failure(__LINE__);
    }
    return args;
}
- (void)launchSafari:(NSURL *)url completion:(void (^)(NSError *))completion {
    self.page=url; completion(nil);
}
#ifdef APRON_CALLBACK_CHECK
// No generated core or real browser participates in this host-only callback test.
static int visit(NSURL *redirect, NSString *host, NSString *path) {
    int fd=socket(AF_INET,SOCK_STREAM,0);
    if (fd<0 || ![redirect.host isEqual:@"127.0.0.1"] || redirect.port.intValue<1024) failure(__LINE__);
    struct sockaddr_in addr={.sin_len=sizeof(addr),.sin_family=AF_INET,.sin_port=htons(redirect.port.intValue),
        .sin_addr.s_addr=htonl(INADDR_LOOPBACK)};
    if (connect(fd,(struct sockaddr *)&addr,sizeof(addr))) { close(fd); return 0; }
    NSString *request=[NSString stringWithFormat:@"GET %@ HTTP/1.1\r\nHost: %@\r\n\r\n",path,host];
    if (send(fd,request.UTF8String,request.length,0)!=request.length) failure(__LINE__);
    char response[1024]={0};
    ssize_t n=recv(fd,response,sizeof(response)-1,0);
    close(fd);
    int status=0;
    if (n<0 || sscanf(response,"HTTP/1.1 %d",&status)!=1 || strstr(response,"fake-code")) failure(__LINE__);
    return status;
}
- (void)callbackChecks {
    [self disconnect]; address.stringValue=@"wss://accounts.invalid/";
    NSString *page=@"https://accounts.invalid/oauth/authorize?scope=basic";
    if (safari.hidden || !safari.enabled || NSIntersectsRect(safari.frame,signIn.frame) ||
        NSIntersectsRect(safari.frame,alternate.frame)) failure(__LINE__);
    [self startAccount:page]; // A browser session is pending, just as with a stalled default browser.
    if (safari.hidden || !safari.enabled || NSIntersectsRect(safari.frame,sidebar.frame)) failure(__LINE__);
    ASWebAuthenticationSessionCompletionHandler stale=self.finish;
    [safari performClick:nil];
    Peer *p=(Peer *)socket;
    [self consume:[self accountBanner]];
    NSDictionary *auth=first(drain(p),@"auth");
    [self consume:success(auth,@{@"external":@{@"url":page}})];
    stale(nil,nil);
    if (!localReturn || !login || socket || !safari.hidden || !useSafari) failure(__LINE__);
    NSMutableDictionary *query=[NSMutableDictionary new];
    for (NSURLQueryItem *item in [NSURLComponents componentsWithURL:self.page resolvingAgainstBaseURL:NO].queryItems)
        query[item.name]=item.value;
    NSURL *redirect=[NSURL URLWithString:query[@"redirect_uri"]];
    if (![redirect.scheme isEqual:@"http"] || ![redirect.path isEqual:@"/signed-in"] ||
        ![query[@"code_challenge_method"] isEqual:@"S256"] || [query[@"state"] length]!=43) failure(__LINE__);
    NSString *host=[NSString stringWithFormat:@"127.0.0.1:%@",redirect.port];
    NSString *path=[NSString stringWithFormat:@"/signed-in?state=%@&code=fake-code&iss=https%%3A%%2F%%2Faccounts.invalid",query[@"state"]];
    if (visit(redirect,@"elsewhere.invalid",path)!=400 ||
        visit(redirect,host,@"/other")!=400 ||
        visit(redirect,host,@"/signed-in?state=stale&code=wrong")!=400 ||
        visit(redirect,host,[path stringByAppendingString:@"&state=duplicate"])!=400 ||
        visit(redirect,host,path)!=200) failure(__LINE__);
    NSDate *end=[NSDate dateWithTimeIntervalSinceNow:3];
    while (!socket && end.timeIntervalSinceNow>0)
        [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:.01]];
    if (!socket || localReturn || !redemption || login) failure(__LINE__);
    [self consume:[self accountBanner]];
    NSDictionary *finish=first(drain((Peer *)socket),@"auth");
    if (![finish[@"params"][@"code"] isEqual:@"fake-code"] ||
        ![finish[@"params"][@"redirect_uri"] isEqual:redirect.absoluteString] ||
        [finish[@"params"][@"code_verifier"] length]!=43) failure(__LINE__);
    [self consume:success(finish,@{@"you":@{@"user_id":@"returning"},@"token":@"fake-session"})];
    if (!authorized || !browserAccount || ![identity isEqual:@"returning"] || redemption) failure(__LINE__);
    [self disconnect];
    if (visit(redirect,host,path)!=0) failure(__LINE__);
    puts("Safari fallback verified: four rejected callbacks, PKCE redemption and listener shutdown");
}
#endif
- (NSDictionary *)accountChecks {
    Peer *guest=[self attach:@"accounts"];
    [self consume:[self accountBanner]];
    NSDictionary *restricted=@{@"user_id":@"guest_1",@"ext":@{@"permissions":@{@"write":@NO}}};
    [self consume:success(first(drain(guest),@"auth"),@{@"you":restricted})];
    NSDictionary *rooms=@{@"joined":@[@{@"room_id":@"general"}]};
    [self consume:success(first(drain(guest),@"room_list"),rooms)];
    [self consume:message(@"general",@"501",@"guest_1",@"hello")];
    [self normalRoom]; [self selectFirst];
    [window makeFirstResponder:composer]; [self type:@"guest note"]; [self key:@"\r"];
    [self send:nil]; [self react:nil];
    NSUInteger guestWrites=drain(guest).count, rejectedPages=0, rejectedCallbacks=0;
    if (send.enabled || membership.enabled || reply.enabled || react.enabled || edit.enabled || remove.enabled ||
        ![composer.stringValue isEqual:@"guest note"] || guestWrites || !signIn.enabled ||
        NSIntersectsRect(sidebar.frame,signIn.frame)) failure(__LINE__);
    NSString *guestKey=scope, *draftKey=activeDraft;
    NSString *page=@"https://accounts.invalid/oauth/authorize?scope=basic";
    for (NSString *bad in @[@"https://elsewhere.invalid/authorize",@"http://accounts.invalid/",
            @"https://accounts.invalid/?state=bad",@"https://accounts.invalid:9443/"]) {
        if ([self startAccount:bad].count || self.page || connected) failure(__LINE__);
        rejectedPages++;
    }
    NSDictionary *args=[self startAccount:page];
    ASWebAuthenticationSessionCompletionHandler stale=self.finish;
    NSString *prefix=[args[@"redirect_uri"] stringByAppendingString:@"?code=fake&state="];
    NSString *old=[prefix stringByAppendingString:args[@"state"]];
    [self disconnect];
    for (NSString *bad in @[@"mismatch",@"denied",@"duplicate",@"issuer",@"path",@"canceled"]) {
        NSDictionary *next=[self startAccount:page];
        if ([next[@"state"] isEqual:args[@"state"]]) failure(__LINE__);
        stale([NSURL URLWithString:old],nil);
        if (socket || !signingIn) failure(__LINE__);
        NSString *response=[prefix stringByAppendingString:next[@"state"]];
        if ([bad isEqual:@"mismatch"]) response=old;
        if ([bad isEqual:@"denied"]) response=[NSString stringWithFormat:@"%@?error=access_denied&state=%@",next[@"redirect_uri"],next[@"state"]];
        if ([bad isEqual:@"duplicate"]) response=[response stringByAppendingString:@"&code=second"];
        if ([bad isEqual:@"issuer"]) response=[response stringByAppendingString:@"&iss=https://other.invalid"];
        if ([bad isEqual:@"path"]) response=[response stringByReplacingOccurrencesOfString:@"signed-in" withString:@"wrong"];
        if ([bad isEqual:@"canceled"]) self.finish(nil,[NSError errorWithDomain:@"AuthenticationServicesBrowserTest"
                                                        code:ASWebAuthenticationSessionErrorCodeCanceledLogin userInfo:nil]);
        else self.finish([NSURL URLWithString:response],nil);
        if (socket || connected || signingIn || credential || redemption) failure(__LINE__);
        BOOL expectedCancel=[bad isEqual:@"denied"] || [bad isEqual:@"canceled"];
        if (![status.stringValue isEqual:expectedCancel?@"Sign-in canceled":@"Invalid sign-in reply · Start again"]) failure(__LINE__);
        rejectedCallbacks++;
    }
    args=[self startAccount:page];
    self.finish([NSURL URLWithString:[prefix stringByAppendingString:args[@"state"]]],nil);
    [self consume:[self accountBanner]];
    NSDictionary *refused=first(drain((Peer *)socket),@"auth");
    [self consume:@{@"id":refused[@"id"],@"error":@{@"name":@"denied",@"message":@"never show raw auth errors"}}];
    if (![status.stringValue isEqual:@"Server rejected sign-in · Start again"] || connected || redemption || credential)
        failure(__LINE__);
    args=[self startAccount:page];
    NSURL *callback=[NSURL URLWithString:[NSString stringWithFormat:@"%@%@&iss=https://accounts.invalid",prefix,args[@"state"]]];
    self.finish(callback,nil);
    Peer *account=(Peer *)socket;
    self.finish(callback,nil);
    if (!account || socket!=(id)account || account.writes.count) failure(__LINE__);
    [self consume:[self accountBanner]];
    NSArray *writes=drain(account);
    NSDictionary *finish=first(writes,@"auth"), *params=finish[@"params"];
    NSString *verifier=str(params[@"code_verifier"]);
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(verifier.UTF8String,(CC_LONG)verifier.length,digest);
    NSString *encoded=[[NSData dataWithBytes:digest length:sizeof digest] base64EncodedStringWithOptions:0];
    encoded=[encoded stringByReplacingOccurrencesOfString:@"+" withString:@"-"];
    encoded=[encoded stringByReplacingOccurrencesOfString:@"/" withString:@"_"];
    if (writes.count!=1 || verifier.length!=43 || ![encoded hasPrefix:args[@"code_challenge"]] ||
        [args[@"code_challenge"] length]!=43 || ![params[@"scheme"] isEqual:@"external"] ||
        ![params[@"client_id"] isEqual:args[@"client_id"]] || ![params[@"redirect_uri"] isEqual:args[@"redirect_uri"]] ||
        ![params[@"code"] isEqual:@"fake"] || params[@"name"]) failure(__LINE__);
    NSDictionary *you=@{@"user_id":@"existing"};
    [self consume:success(finish,@{@"you":you,@"token":@"test-session-only"})];
    [self consume:success(first(drain(account),@"room_list"),rooms)];
    if (!authorized || !send.enabled || [scope isEqual:guestKey] || ![username isEqual:@"@existing"] ||
        composer.stringValue.length || restoreGuest.hidden || redemption || !signIn.hidden) failure(__LINE__);
    [restoreGuest performClick:nil];
    if (![composer.stringValue isEqual:@"guest note"] || drain(account).count || !restoreGuest.hidden) failure(__LINE__);
    [self type:@"account draft"];
    [self consume:@{@"method":@"user",@"params":@{@"you":@{@"user_id":@"existing",@"ext":restricted[@"ext"]}}}];
    if (send.enabled || !readOnly) failure(__LINE__);
    [self consume:@{@"method":@"user",@"params":@{@"you":you}}];
    if (!send.enabled || readOnly) failure(__LINE__);
    [self closeSocket]; [self openSocket]; Peer *again=(Peer *)socket;
    [self consume:[self accountBanner]];
    NSDictionary *resume=first(drain(again),@"auth");
    if (![resume[@"params"] isEqual:@{@"scheme":@"token",@"token":@"test-session-only"}]) failure(__LINE__);
    [self consume:success(resume,@{@"you":you})];
    [self consume:success(first(drain(again),@"room_list"),rooms)];
    if (drain(again).count || ![composer.stringValue isEqual:@"account draft"]) failure(__LINE__);
    [self send:nil];
    NSDictionary *post=first(drain(again),@"message");
    if (![post[@"params"][@"body"][@"text"] isEqual:@"account draft"]) failure(__LINE__);
    [self consume:@{@"id":post[@"id"],@"error":@{@"name":@"denied",@"message":@"Room is read only"}}];
    if (![composer.stringValue isEqual:@"account draft"] || ![status.stringValue containsString:@"Draft kept"]) failure(__LINE__);
    NSUserDefaults *prefs=NSUserDefaults.standardUserDefaults;
    if (![[prefs objectForKey:guestKey][@"drafts"][draftKey] isEqual:@"guest note"] ||
        ![[prefs objectForKey:scope][@"drafts"][draftKey] isEqual:@"account draft"] ||
        [prefs.dictionaryRepresentation.description containsString:@"test-session-only"]) failure(__LINE__);
    [self forget:nil]; [prefs removeObjectForKey:guestKey];
    if (credential || redemption || browserAccount || login) failure(__LINE__);
    return @{@"guestWrites":@(guestWrites),@"rejectedPages":@(rejectedPages),@"rejectedCallbacks":@(rejectedCallbacks),@"pkce":@YES,
             @"draftTransfer":@"explicit",@"reconnect":@"token",@"deniedDraft":@"kept"};
}

- (void)verifySpacing {
    NSArray *lines=@[@[connect,forget],@[reply,edit,remove,react,undoResolve,resolve],@[composer,send]];
    for (NSArray *line in lines) {
        CGFloat edge=0;
        for (NSView *v in line) {
            if (NSMinX(v.frame)<edge+10 || NSMaxX(v.frame)>NSWidth(window.contentView.bounds)-16) failure(__LINE__);
            edge=NSMaxX(v.frame);
        }
    }
    if (!jump.hidden && NSMaxX(context.frame)+10>NSMinX(jump.frame)) failure(__LINE__);
    if (NSMaxX(forget.frame)>208 || NSMinX(reply.frame)<244 ||
        NSIntersectsRect(search.frame,heading.frame) || NSIntersectsRect(picker.frame,sidebar.frame)) failure(__LINE__);
    if (workflow.count && (NSMinX(membership.frame)-NSMaxX(focusFilter.frame)<10 ||
        NSMinX(keyboard.frame)-NSMaxX(draftSuggestion.frame)<10)) failure(__LINE__);
}
- (void)interactions {
    [self disconnect];
    // Pasting a room link never dispatches a request or forwards a token.
    for (NSString *bad in @[
        @"https://other.invalid/#server=wss://test.invalid/&room=42",
        @"https://link.apron.chat/#server=ws://test.invalid/&room=42",
        @"https://link.apron.chat/#server=wss://test.invalid/&room=42&room=32",
        @"https://link.apron.chat/#server=wss://a:b@test.invalid/&room=42",
        @"https://link.apron.chat/#server=wss://test.invalid/&room=42&token=fake"]) {
        address.stringValue=bad; handle.stringValue=@"Ada";
        [self toggle:nil]; if (connected) failure(__LINE__);
    }
    address.stringValue=@"https://link.apron.chat/#server=wss://test.invalid/&room=42";
    token.stringValue=@"fake"; [self toggle:nil]; if (connected) failure(__LINE__);
    token.stringValue=@""; [self toggle:nil]; Peer *p=(Peer *)socket;
    if (!connected || ![address.stringValue isEqual:@"wss://test.invalid/"] || drain(p).count) failure(__LINE__);
    [self auth:p features:@[@"rooms"]];
    [self consume:success(first(drain(p),@"room_list"),@{@"joined":@[@{@"room_id":@"general",@"title":@"Lobby"}],
        @"not_joined":@[@{@"room_id":@"42",@"title":@"Kitchen"}]})];
    if (![room isEqual:@"42"] || !membership.enabled || send.enabled || drain(p).count) failure(__LINE__);
    [picker selectItemWithTitle:@"# Lobby"]; [self switchRoom:nil];
    [self type:@"Keep this draft"];
    [self consume:message(@"general",@"901",@"a",@"Morning tea")];
    [self consume:message(@"general",@"902",@"b",@"Evening coffee")];
    for (NSString *appearance in @[NSAppearanceNameAqua,NSAppearanceNameDarkAqua]) {
        window.appearance=[NSAppearance appearanceNamed:appearance];
        for (NSNumber *width in @[@1036,@870,@770]) {
            [window setContentSize:NSMakeSize(width.doubleValue,width.intValue==770?536:708)];
            [self layout:nil]; [self verifySpacing];
            if (![picker.titleOfSelectedItem isEqual:@"# Lobby"] || ![[(NSPopUpButtonCell *)picker.cell menuItem].title containsString:@"⌘K"]) failure(__LINE__);
        }
    }
    window.appearance=nil;
    // Send the same previous/next actions used by the command-bracket menu.
    NSMenuItem *step=[[NSMenuItem alloc] initWithTitle:@"Next Room" action:@selector(stepRoom:) keyEquivalent:@"]"];
    step.tag=1;
    if (![NSApp sendAction:step.action to:self from:step] || ![room isEqual:@"42"]) failure(__LINE__);
    step.tag=-1;
    if (![NSApp sendAction:step.action to:self from:step] || ![room isEqual:@"general"] ||
        ![composer.stringValue isEqual:@"Keep this draft"]) failure(__LINE__);
    [window makeFirstResponder:search];
    search.stringValue=@"COFFEE"; [self controlTextDidChange:[NSNotification notificationWithName:NSControlTextDidChangeNotification object:search]];
    if (![self.rowIDs isEqual:@[@"902"]] || ![composer.stringValue isEqual:@"Keep this draft"]) failure(__LINE__);
    search.stringValue=@"USER:@b room:\"Lobby\" evening   cöffee"; [search sendAction:search.action to:search.target];
    if (![self.rowIDs isEqual:@[@"902"]] || jump.hidden || !jump.enabled || ![context.stringValue hasPrefix:@"1 match "]) failure(__LINE__);
    [window makeFirstResponder:table]; [self key:@"\r"];
    if (search.stringValue.length || !returnPoint || rows.count!=2 || table.selectedRow!=1) failure(__LINE__);
    [self key:@"\033"];
    if (returnPoint || ![self.rowIDs isEqual:@[@"902"]] || ![composer.stringValue isEqual:@"Keep this draft"]) failure(__LINE__);
    search.stringValue=@"user:@a user:@b room:#general"; [search sendAction:search.action to:search.target];
    if (rows.count!=2) failure(__LINE__);
    search.stringValue=@"user:@b room:#other"; [search sendAction:search.action to:search.target];
    if (rows.count) failure(__LINE__);
    NSMutableDictionary *quoted=[message(@"general",@"903",@"c",@"Save me some") [@"params"] mutableCopy];
    quoted[@"reply_to"]=@{@"message_id":@"901"};
    [self consume:@{@"method":@"message",@"params":quoted}];
    search.stringValue=@"user:c"; [search sendAction:search.action to:search.target];
    [window makeFirstResponder:table]; [self key:@"o"];
    if (![[self selected][@"message_id"] isEqual:@"901"] || !returnPoint) failure(__LINE__);
    [jump sendAction:jump.action to:jump.target];
    if (![[self selected][@"message_id"] isEqual:@"903"] || returnPoint || drain(p).count) failure(__LINE__);
    search.stringValue=@"not in this room"; [search sendAction:search.action to:search.target];
    if (rows.count || emptyTitle.hidden) failure(__LINE__);
    privacy.state=NSControlStateValueOn; [privacy sendAction:privacy.action to:privacy.target];
    if (search.enabled || search.stringValue.length || [heading.stringValue containsString:@"Lobby"] || send.enabled) failure(__LINE__);
    privacy.state=NSControlStateValueOff; [privacy sendAction:privacy.action to:privacy.target];
    if (apron_triage()) {
        [picker selectItemAtIndex:0]; [self switchRoom:nil]; [self selectFirst];
        [window makeFirstResponder:table];
        search.stringValue=@"room:#general user:b"; [search sendAction:search.action to:search.target];
        if (rows.count!=1 || !inbox) failure(__LINE__);
        [self key:@"\r"];
        if (inbox || ![room isEqual:@"general"] || rows.count!=3 || table.selectedRow!=1) failure(__LINE__);
        [self key:@"\033"];
        if (!inbox || rows.count!=1 || ![[self selected][@"message_id"] isEqual:@"902"]) failure(__LINE__);
        [self key:@"\033"];
        NSArray *before=self.rowIDs;
        [self key:@"d"]; if (rows.count+1!=before.count) failure(__LINE__);
        [self key:@"u"]; if (![before isEqual:self.rowIDs] || drain(p).count) failure(__LINE__);
    }
    [self forget:nil];
    [window setContentSize:NSMakeSize(1036,708)];
}

- (NSDictionary *)triage:(BOOL)restart {
    Peer *p=[self attach:@"triage"];
    if (restart) {
        [self consume:advertise(@[@"rooms"])];
        [self consume:success(first(drain(p),@"auth"),@{@"you":@{@"user_id":@"guest_new"}})];
    } else [self auth:p features:@[@"rooms"]];
    drain(p);
    [self consume:message(@"ops",@"101",@"a",@"ops")];
    [self consume:message(@"dev",@"102",@"b",@"dev")];
    if (restart) {
        [self consume:message(@"ops",@"103",@"a",@"ops2")];
        // Guest IDs change after a reconnect. Only the acknowledged reply is ours.
        [self consume:message(@"dev",@"104",@"guest_1",@"jkd")];
        NSArray *remaining=ids(rows);
        [self consume:message(@"dev",@"105",@"guest_1",@"separate guest")];
        if (![ids(rows) containsObject:@"dev/105"]) failure(__LINE__);
        [self attach:@"triage2"]; [self consume:advertise(@[])];
        Peer *other=(Peer *)socket;
        [self consume:success(first(drain(other),@"auth"),@{@"you":@{@"user_id":@"guest_1"}})];
        [self consume:message(@"dev",@"102",@"b",@"dev")];
        return @{@"restarted":remaining,@"otherServer":ids(rows)};
    }
    [window makeFirstResponder:table];
    NSMutableDictionary *out=[NSMutableDictionary new]; out[@"initial"]=ids(rows);
    InputWindow *log=(InputWindow *)window;
    log.keys=[NSMutableArray new]; log.pointer=[NSMutableArray new];
    NSMutableArray *selected=[NSMutableArray new];
    for (NSString *key in @[@"j",@"k",@"j"]) {
        [self key:key]; [selected addObject:[self cursor]];
    }
    out[@"keys"]=log.keys.copy; out[@"selected"]=selected;
    [self consume:message(@"ops",@"103",@"a",@"ops2")]; out[@"afterArrival"]=[self cursor];
    [log.keys removeAllObjects];
    NSMutableArray *commands=[NSMutableArray new];
    [self key:@"r"];
    for (NSString *key in @[@"j",@"k",@"d"]) {
        NSString *prior=[self cursor];
        [self key:key];
        if (![[self cursor] isEqual:prior] || !composer.currentEditor || !mode.length) [commands addObject:key];
    }
    [self key:@"\033"];
    out[@"afterEscape"]=[self cursor];
    [self key:@"r"];
    out[@"restoredText"]=composer.stringValue;
    [self key:@"\r"];
    NSArray *sent=drain(p);
    out[@"sent"]=sent; out[@"replyKeys"]=log.keys.copy; out[@"whileTyping"]=commands;
    [self consume:success(first(sent,@"message"),@{@"message_id":@"104"})];
    [log.keys removeAllObjects];
    [self key:@"d"];
    if (log.keys.count==1) out[@"resolveKey"]=log.keys.firstObject;
    out[@"resolveWrites"]=drain(p); out[@"remaining"]=ids(rows);
    out[@"pointerEvents"]=log.pointer.copy;
    return out;
}
@end

int main(int argc, const char **argv) {
    @autoreleasepool {
        if(argc!=3) return 2;
        testProfile=[NSString stringWithUTF8String:argv[1]];
        BOOL restart=!strcmp(argv[2],"restart");
        [NSApplication sharedApplication];
        fetches=[NSMutableArray new];
        if (![NSURLProtocol registerClass:FetchAudit.class]) return 3;
        Observation *client=[Observation new];
        NSApp.delegate=client;
        [client buildWindow];
#ifdef APRON_CALLBACK_CHECK
        [client callbackChecks];
        return 0;
#endif
        if(!strcmp(argv[2],"preview")) { NSString *prefix=testProfile; testProfile=@"demo"; [client preview:prefix]; return 0; }
        NSMutableDictionary *obs=[NSMutableDictionary new];
#ifdef APRON_FACTORY_OBSERVE
        obs[@"presentation"]=[client presentation];
        if (!restart) obs[@"account"]=[client accountChecks];
#endif
        if(!restart) { obs[@"customSession"]=@([client customSession]); [client interactions]; [obs addEntriesFromDictionary:[client session]]; obs[@"recovery"]=[client recover]; }
        obs[@"draft"]=[client draft:restart];
        if(apron_triage()) obs[@"triage"]=[client triage:restart];
        [client disconnect];
        NSArray *connections=networkSockets();
        @synchronized(fetches) {
            if (restart && (connections.count || fetches.count)) return 4;
            if (!restart) {
                obs[@"native"][@"externalConnections"]=connections;
                obs[@"rendering"][@"remoteFetches"]=fetches.copy;
            }
        }
        [NSUserDefaults.standardUserDefaults synchronize];
        puts([[[NSString alloc] initWithData:json(obs) encoding:NSUTF8StringEncoding] UTF8String]);
    }
    return 0;
}
