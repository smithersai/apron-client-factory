#import "window.h"
#import <netinet/in.h>
#import <sys/socket.h>
#import <fcntl.h>
#import <unistd.h>
static NSDictionary *core(NSDictionary *event) {
    NSString *input = [[NSString alloc] initWithData:json(event) encoding:NSUTF8StringEncoding];
    char *reply = apron_event(input.UTF8String);
    if (!reply) return @{};
    NSDictionary *out = decode([NSData dataWithBytes:reply length:strlen(reply)]);
    apron_free(reply);
    return out;
}
static NSString *hashKey(NSString *s) {
    NSData *bytes = [s dataUsingEncoding:NSUTF8StringEncoding];
    unsigned char d[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(bytes.bytes,(CC_LONG)bytes.length,d);
    NSMutableString *key = [NSMutableString new];
    for (int i=0;i<sizeof(d);i++) [key appendFormat:@"%02x",d[i]];
    return key;
}
static NSURL *endpoint(NSString *s) {
    s=[s stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    if (!s.length || [s rangeOfCharacterFromSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].location!=NSNotFound) return nil;
    if (![s containsString:@"://"]) {
        NSString *lower=s.lowercaseString;
        BOOL loop=[lower hasPrefix:@"localhost:"] || [lower hasPrefix:@"127.0.0.1:"] || [lower hasPrefix:@"[::1]:"];
        s=[(loop?@"ws://":@"wss://") stringByAppendingString:s];
    }
    NSURLComponents *u = [NSURLComponents componentsWithString:s];
    NSString *host = u.host.lowercaseString;
    BOOL local = [@[@"localhost",@"127.0.0.1",@"::1",@"[::1]"] containsObject:host ?: @""];
    if (!host.length || u.user || u.password || u.query || u.fragment ||
        !([u.scheme.lowercaseString isEqual:@"wss"] || (local && [u.scheme.lowercaseString isEqual:@"ws"])) ||
        (u.port && (u.port.intValue < 1 || u.port.intValue > 65535))) return nil;
    u.host = host; u.scheme = u.scheme.lowercaseString;
    if (!u.path.length) u.path = local ? @"/ws" : @"/";
    return u.URL;
}

// Apron §4.12. A browser round trip is bound to one server, one attempt and
// one verifier. Relay supports same-origin HTTPS authorization on WSS servers.
static NSString *const clientID=@"local.smithers.apron.relay";
static NSString *const redirectURI=@"local.smithers.apron.relay:/signed-in";
static NSString *base64URL(NSData *bytes) {
    NSString *s=[bytes base64EncodedStringWithOptions:0];
    s=[s stringByReplacingOccurrencesOfString:@"+" withString:@"-"];
    s=[s stringByReplacingOccurrencesOfString:@"/" withString:@"_"];
    return [s stringByReplacingOccurrencesOfString:@"=" withString:@""];
}
static NSString *nonce(void) {
    NSMutableData *data=[NSMutableData dataWithLength:32];
    if (SecRandomCopyBytes(kSecRandomDefault,data.length,data.mutableBytes)!=errSecSuccess) return nil;
    return base64URL(data);
}
// Safari's ordinary Open URL path bypasses a stalled default-browser auth
// session. Each attempt owns a new loopback port, so another Relay build
// registered on this Mac cannot receive the return URL (RFC 8252 §7.3).
@interface LocalReturn : NSObject
@property(nonatomic,readonly) NSString *redirect;
- (void)listenForState:(NSString *)expected completion:(void (^)(NSURL *))completion;
- (void)stop;
@end

static NSURL *readCallback(int fd, NSString *redirect, NSString *expected) {
    char buffer[16384];
    size_t used=0;
    struct timeval timeout={.tv_sec=2};
    setsockopt(fd,SOL_SOCKET,SO_RCVTIMEO,&timeout,sizeof(timeout));
    double until=NSProcessInfo.processInfo.systemUptime+2;
    while (used<sizeof(buffer) && NSProcessInfo.processInfo.systemUptime<until) {
        ssize_t n=recv(fd,buffer+used,sizeof(buffer)-used,0);
        if (n<=0) return nil;
        used+=n;
        if (!memmem(buffer,used,"\r\n\r\n",4)) continue;
        NSString *request=[[NSString alloc] initWithBytes:buffer length:used encoding:NSASCIIStringEncoding];
        NSArray *lines=[request componentsSeparatedByString:@"\r\n"];
        NSArray *start=[lines.firstObject componentsSeparatedByString:@" "];
        if (start.count!=3 || ![start[0] isEqual:@"GET"] || ![start[2] isEqual:@"HTTP/1.1"] ||
            ![start[1] hasPrefix:@"/signed-in?"]) return nil;
        NSString *host=nil;
        for (NSString *line in lines) {
            if (!line.length) break;
            if (![line.lowercaseString hasPrefix:@"host:"]) continue;
            if (host) return nil;
            host=[[line substringFromIndex:5] stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceCharacterSet];
        }
        if (![[NSString stringWithFormat:@"http://%@/signed-in",host] isEqual:redirect]) return nil;
        NSURLComponents *u=[NSURLComponents componentsWithString:[@"http://" stringByAppendingFormat:@"%@%@",host,start[1]]];
        if (!u.URL || u.fragment) return nil;
        NSInteger states=0;
        for (NSURLQueryItem *item in u.queryItems) if ([item.name isEqual:@"state"]) {
            if (![item.value isEqual:expected]) return nil;
            states++;
        }
        return states==1 ? u.URL : nil;
    }
    return nil;
}

@implementation LocalReturn {
    dispatch_source_t _listener;
}
- (instancetype)init {
    if (!(self=[super init])) return nil;
    int fd=socket(AF_INET,SOCK_STREAM,0);
    if (fd<0) return nil;
    struct sockaddr_in addr={.sin_len=sizeof(addr),.sin_family=AF_INET,.sin_addr.s_addr=htonl(INADDR_LOOPBACK)};
    socklen_t len=sizeof(addr);
    if (bind(fd,(struct sockaddr *)&addr,len) || listen(fd,4) ||
        getsockname(fd,(struct sockaddr *)&addr,&len) || fcntl(fd,F_SETFL,O_NONBLOCK)<0) {
        close(fd); return nil;
    }
    _redirect=[NSString stringWithFormat:@"http://127.0.0.1:%u/signed-in",ntohs(addr.sin_port)];
    _listener=dispatch_source_create(DISPATCH_SOURCE_TYPE_READ,fd,0,dispatch_queue_create("relay.login",DISPATCH_QUEUE_SERIAL));
    dispatch_source_set_cancel_handler(_listener,^{ close(fd); });
    return self;
}
- (void)listenForState:(NSString *)expected completion:(void (^)(NSURL *))completion {
    NSString *redirect=_redirect;
    int fd=(int)dispatch_source_get_handle(_listener);
    dispatch_source_set_event_handler(_listener,^{
        int peer=accept(fd,NULL,NULL);
        if (peer<0) return;
        int yes=1;
        setsockopt(peer,SOL_SOCKET,SO_NOSIGPIPE,&yes,sizeof(yes));
        fcntl(peer,F_SETFL,0);
        NSURL *url=readCallback(peer,redirect,expected);
        // No credentials, remote assets or query strings in the response.
        const char *reply=url ?
            "HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\nReturn to Relay to check your sign-in. You can close this tab." :
            "HTTP/1.1 400 Bad Request\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n";
        send(peer,reply,strlen(reply),0);
        close(peer);
        if (url) dispatch_async(dispatch_get_main_queue(),^{ completion(url); });
    });
    dispatch_activate(_listener);
}
- (void)stop {
    if (_listener) {
        dispatch_source_cancel(_listener);
        dispatch_activate(_listener); // Also release a listener canceled before activation.
        _listener=nil;
    }
}
- (void)dealloc { [self stop]; }
@end

@interface BrowserLogin : NSObject
@property(nonatomic,readonly) NSURL *url;
@property(nonatomic,readonly) NSString *state;
@property(nonatomic,readonly) BOOL declined;
- (instancetype)initWithServer:(NSURL *)server external:(NSDictionary *)external redirect:(NSString *)redirect;
- (NSDictionary *)redeem:(NSURL *)callback;
@end
@implementation BrowserLogin {
    NSString *_origin, *_redirect, *_verifier;
}
- (instancetype)initWithServer:(NSURL *)server external:(NSDictionary *)external redirect:(NSString *)redirect {
    if (!(self=[super init]) || ![server.scheme isEqual:@"wss"]) return nil;
    NSURLComponents *origin=[NSURLComponents componentsWithURL:server resolvingAgainstBaseURL:NO];
    origin.scheme=@"https"; origin.path=@"";
    if (origin.port.integerValue==443) origin.port=nil;
    _origin=origin.string;
    NSURLComponents *page=[NSURLComponents componentsWithString:str(external[@"url"])];
    if (![page.scheme isEqual:@"https"] || page.user || page.password || page.fragment ||
        ![page.host.lowercaseString isEqual:origin.host.lowercaseString] ||
        (page.port ?: @443).integerValue!=(origin.port ?: @443).integerValue ||
        (external[@"issuer"] && ![external[@"issuer"] isEqual:_origin])) return nil;
    _redirect=redirect; _state=nonce(); _verifier=nonce();
    if (!_state || !_verifier) return nil;
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(_verifier.UTF8String,(CC_LONG)_verifier.length,digest);
    NSString *challenge=base64URL([NSData dataWithBytes:digest length:sizeof digest]);
    NSDictionary *args=@{@"response_type":@"code",@"client_id":clientID,@"redirect_uri":_redirect,
                         @"resource":_origin,@"state":_state,@"code_challenge":challenge,@"code_challenge_method":@"S256"};
    NSMutableArray *query=[NSMutableArray arrayWithArray:page.queryItems ?: @[]];
    for (NSURLQueryItem *item in query) if (args[item.name]) return nil;
    for (NSString *key in args) [query addObject:[NSURLQueryItem queryItemWithName:key value:args[key]]];
    page.queryItems=query;
    _url=page.URL;
    return _url ? self : nil;
}
- (NSDictionary *)redeem:(NSURL *)callback {
    NSString *verifier=_verifier; _verifier=nil;
    if (!callback || !verifier) return nil;
    NSURLComponents *u=[NSURLComponents componentsWithURL:callback resolvingAgainstBaseURL:NO];
    NSArray *query=u.queryItems; u.query=nil;
    if (![u.string isEqual:_redirect]) return nil;
    NSMutableDictionary *args=[NSMutableDictionary new];
    for (NSURLQueryItem *item in query) {
        if (args[item.name] || !item.value) return nil;
        args[item.name]=item.value;
    }
    if (![args[@"state"] isEqual:_state] || (args[@"iss"] && ![args[@"iss"] isEqual:_origin])) return nil;
    if (args[@"error"] || !str(args[@"code"]).length) {
        _declined=[args[@"error"] isEqual:@"access_denied"] && !args[@"code"];
        return nil;
    }
    return @{@"scheme":@"external",@"code":args[@"code"],@"client_id":clientID,
             @"redirect_uri":_redirect,@"code_verifier":verifier};
}
@end

// Cursor arithmetic mirrors Apron v11 section 4.3.2 (inclusive decimal bounds).
static NSString *successor(NSString *identifier) {
    if (!identifier.length || [identifier rangeOfCharacterFromSet:NSCharacterSet.decimalDigitCharacterSet.invertedSet].location!=NSNotFound) return nil;
    unsigned long long n=strtoull(identifier.UTF8String,NULL,10);
    return n==ULLONG_MAX?nil:[@(n+1) stringValue];
}
static NSDictionary *bounds(NSString *rid,NSString *checkpoint,NSString *head) {
    NSString *after=successor(checkpoint);
    if (!rid.length || !head.length || !after || [after compare:head options:NSNumericSearch]==NSOrderedDescending) return nil;
    return @{@"room_id":rid,@"after":after,@"before":head};
}
// Legacy builds use the same platform defaults without factory flags.
#ifndef APRON_PALETTE
#define APRON_PALETTE 0
#define APRON_TEXT_SIZE 15
#define APRON_PRIVATE_START 0
#define APRON_SLASH_SEARCH 0
#endif
static NSColor *ink(void) {
    if (APRON_PALETTE==1) return [NSColor colorWithSRGBRed:.015 green:.37 blue:.38 alpha:1];
    if (APRON_PALETTE==2) return [NSColor colorWithSRGBRed:.64 green:.21 blue:.10 alpha:1];
    return apron_triage() ? [NSColor colorWithSRGBRed:.27 green:.23 blue:.63 alpha:1] :
        [NSColor colorWithSRGBRed:.015 green:.37 blue:.38 alpha:1];
}
static NSColor *accent(void) {
    return [NSColor colorWithName:nil dynamicProvider:^NSColor *(NSAppearance *a) {
        if ([[a bestMatchFromAppearancesWithNames:@[NSAppearanceNameDarkAqua,NSAppearanceNameAqua]] isEqual:NSAppearanceNameDarkAqua]) {
            if (APRON_PALETTE==1) return [NSColor colorWithSRGBRed:.38 green:.85 blue:.8 alpha:1];
            if (APRON_PALETTE==2) return [NSColor colorWithSRGBRed:1 green:.68 blue:.52 alpha:1];
            return apron_triage() ? [NSColor colorWithSRGBRed:.72 green:.68 blue:1 alpha:1] : [NSColor colorWithSRGBRed:.38 green:.85 blue:.8 alpha:1];
        }
        return ink();
    }];
}
static NSString *letter(NSString *s) {
    return s.length ? [[s substringWithRange:[s rangeOfComposedCharacterSequenceAtIndex:0]] uppercaseString] : @"?";
}
@interface Canvas : NSView
@end
@implementation Canvas
- (void)drawRect:(NSRect)dirty {
    NSSize size=self.bounds.size;
    [NSColor.textBackgroundColor setFill]; NSRectFill(self.bounds);
    NSColor *deep=[ink() blendedColorWithFraction:.62 ofColor:[NSColor colorWithSRGBRed:.045 green:.07 blue:.14 alpha:1]];
    NSColor *top=[deep blendedColorWithFraction:.26 ofColor:ink()];
    [[[NSGradient alloc] initWithStartingColor:deep endingColor:top] drawInRect:NSMakeRect(0,0,224,size.height) angle:90];
    [NSColor.separatorColor setFill]; NSRectFill(NSMakeRect(224,size.height-88,size.width-224,1));
    NSRectFill(NSMakeRect(244,125,size.width-264,1));
    [[NSColor.whiteColor colorWithAlphaComponent:.15] setFill]; NSRectFill(NSMakeRect(16,125,192,1));
}
@end
@interface RoomChoice : NSButton
@property BOOL current;
@property NSUInteger unreadCount;
@end
@implementation RoomChoice
- (NSRect)focusRingMaskBounds { return self.bounds; }
- (void)drawFocusRingMask {
    [[NSBezierPath bezierPathWithRoundedRect:self.bounds xRadius:8 yRadius:8] fill];
}
- (NSString *)accessibilityLabel {
    NSString *name=self.title;
    if (self.current) name=[name stringByAppendingString:@", selected"];
    if (!self.unreadCount) return name;
    return [name stringByAppendingFormat:@", %lu unread",(unsigned long)self.unreadCount];
}
- (void)drawRect:(NSRect)dirty {
    if (self.current || self.highlighted) {
        [[NSColor.whiteColor colorWithAlphaComponent:self.highlighted?.28:.16] setFill];
        [[NSBezierPath bezierPathWithRoundedRect:self.bounds xRadius:8 yRadius:8] fill];
    }
    NSMutableParagraphStyle *paragraph=[NSMutableParagraphStyle new];
    paragraph.lineBreakMode=NSLineBreakByTruncatingTail;
    NSRect titleRect=NSInsetRect(self.bounds,11,8);
    if (self.current) {
        [NSColor.whiteColor setFill];
        [[NSBezierPath bezierPathWithRoundedRect:NSMakeRect(3,9,3,NSHeight(self.bounds)-18) xRadius:1.5 yRadius:1.5] fill];
    }
    // Keep the count legible even when a long room name is truncated.
    if (self.unreadCount) {
        NSString *count=self.unreadCount>99 ? @"99+" : [NSString stringWithFormat:@"%lu",(unsigned long)self.unreadCount];
        NSDictionary *style=@{NSForegroundColorAttributeName:ink(),
            NSFontAttributeName:[NSFont monospacedDigitSystemFontOfSize:12 weight:NSFontWeightSemibold]};
        NSSize size=[count sizeWithAttributes:style];
        CGFloat width=MAX(22,ceil(size.width)+12);
        NSRect badge=NSMakeRect(NSMaxX(titleRect)-width,NSMidY(self.bounds)-10,width,20);
        [NSColor.whiteColor setFill];
        [[NSBezierPath bezierPathWithRoundedRect:badge xRadius:10 yRadius:10] fill];
        [count drawAtPoint:NSMakePoint(NSMidX(badge)-size.width/2,NSMidY(badge)-size.height/2) withAttributes:style];
        titleRect.size.width-=width+6;
    }
    [self.title drawInRect:titleRect withAttributes:@{
      NSForegroundColorAttributeName:[NSColor.whiteColor colorWithAlphaComponent:self.current?1:.8],
      NSFontAttributeName:[NSFont systemFontOfSize:14 weight:self.current?NSFontWeightSemibold:NSFontWeightRegular],
      NSParagraphStyleAttributeName:paragraph}];
}
@end
@interface MessageRow : NSTableRowView
@end
@implementation MessageRow
- (void)drawSelectionInRect:(NSRect)dirty {
    [[accent() colorWithAlphaComponent:.14] setFill];
    [[NSBezierPath bezierPathWithRoundedRect:NSInsetRect(self.bounds,0,1) xRadius:9 yRadius:9] fill];
    [accent() setFill];
    [[NSBezierPath bezierPathWithRoundedRect:NSMakeRect(0,8,3,NSHeight(self.bounds)-16) xRadius:1.5 yRadius:1.5] fill];
}
@end
@interface MessageLabel : NSTextField
@property(copy) NSString *initial;
@property(strong) NSColor *tint;
@end
@implementation MessageLabel
- (void)drawRect:(NSRect)dirty {
    if (self.initial) {
        NSRect icon=NSMakeRect(6,5,34,34);
        [[self.tint colorWithAlphaComponent:.15] setFill];
        [[NSBezierPath bezierPathWithOvalInRect:icon] fill];
        NSDictionary *style=@{NSForegroundColorAttributeName:self.tint,NSFontAttributeName:[NSFont systemFontOfSize:15 weight:NSFontWeightSemibold]};
        NSSize size=[self.initial sizeWithAttributes:style];
        [self.initial drawAtPoint:NSMakePoint(NSMidX(icon)-size.width/2,NSMidY(icon)-size.height/2) withAttributes:style];
    }
    [super drawRect:dirty];
}
@end
// Parse only the official link shape. Never follow redirects, accept credentials,
// open a connection on paste or automatically join an unjoined room.
static NSDictionary *roomLink(NSString *input) {
    NSURLComponents *url=[NSURLComponents componentsWithString:input];
    if (![url.scheme.lowercaseString isEqual:@"https"] || ![url.host.lowercaseString isEqual:@"link.apron.chat"] ||
        url.port || url.user || url.password || url.query || ![@[@"",@"/"] containsObject:url.path] || !url.fragment.length) return nil;
    NSURLComponents *query=[NSURLComponents componentsWithString:[@"https://link.apron.chat/?" stringByAppendingString:url.percentEncodedFragment]];
    if (!query || query.fragment) return nil;
    NSMutableDictionary *values=[NSMutableDictionary new];
    for (NSURLQueryItem *pair in query.queryItems) {
        if (![@[@"server",@"room"] containsObject:pair.name] || values[pair.name] || !pair.value.length) return nil;
        values[pair.name]=pair.value;
    }
    NSString *roomID=str(values[@"room"]);
    if (!roomID.length || roomID.length>128 || [roomID rangeOfCharacterFromSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].location!=NSNotFound) return nil;
    NSURL *server=endpoint(str(values[@"server"]));
    if (![server.scheme isEqual:@"wss"]) return nil;
    return @{@"room":roomID,@"server":server.absoluteString};
}

// Parse once per search, never per message. Keep the free-text search local.
static NSString *fold(NSString *value) {
    static NSRegularExpression *spaces;
    if (!spaces) spaces=[NSRegularExpression regularExpressionWithPattern:@"\\s+" options:0 error:nil];
    NSString *text=[value stringByFoldingWithOptions:NSCaseInsensitiveSearch|NSDiacriticInsensitiveSearch locale:nil];
    text=[spaces stringByReplacingMatchesInString:text options:0 range:NSMakeRange(0,text.length) withTemplate:@" "];
    return [text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
}
@interface LocalQuery : NSObject
@property (copy) NSString *phrase;
@property (strong) NSMutableSet *users, *rooms;
@end
@implementation LocalQuery
- (instancetype)initWithText:(NSString *)text {
    if (!(self=[super init])) return nil;
    _users=[NSMutableSet new]; _rooms=[NSMutableSet new];
    static NSRegularExpression *filter;
    if (!filter) filter=[NSRegularExpression regularExpressionWithPattern:
        @"(?:^|\\s)(user|room):(?:\"([^\"]*)\"?|(\\S*))" options:NSRegularExpressionCaseInsensitive error:nil];
    NSRange all=NSMakeRange(0,text.length);
    for (NSTextCheckingResult *match in [filter matchesInString:text options:0 range:all]) {
        BOOL person=[[[text substringWithRange:[match rangeAtIndex:1]] lowercaseString] isEqual:@"user"];
        NSRange range=[match rangeAtIndex:2];
        NSString *value=fold([text substringWithRange:range.location==NSNotFound?[match rangeAtIndex:3]:range]);
        if ([value hasPrefix:person?@"@":@"#"]) value=[value substringFromIndex:1];
        if (value.length) [(person?_users:_rooms) addObject:value];
    }
    _phrase=fold([filter stringByReplacingMatchesInString:text options:0 range:all withTemplate:@" "]);
    if (_phrase.length>=2 && [_phrase hasPrefix:@"\""] && [_phrase hasSuffix:@"\""])
        _phrase=fold([_phrase substringWithRange:NSMakeRange(1,_phrase.length-2)]);
    return self;
}
- (BOOL)matches:(NSDictionary *)message title:(NSString *)title {
    NSDictionary *from=dict(message[@"from"]);
    NSString *uid=str(from[@"user_id"]),*name=str(from[@"name"]);
    if (_users.count && ![_users containsObject:fold(uid)] && ![_users containsObject:fold(name)]) return NO;
    if (_rooms.count && ![_rooms containsObject:fold(str(message[@"room_id"]))] && ![_rooms containsObject:fold(title)]) return NO;
    if (!_phrase.length || [fold(str(dict(message[@"body"])[@"text"])) containsString:_phrase]) return YES;
    // Preserve the original name and room lookup for unqualified searches.
    return !_users.count && !_rooms.count && ([fold(name) containsString:_phrase] ||
        [fold(uid) containsString:_phrase] || [fold(title) containsString:_phrase]);
}
@end

@implementation Client
- (NSTextField *)field:(NSString *)label editable:(BOOL)editable {
    NSTextField *v = editable ? [NSTextField textFieldWithString:@""] : [NSTextField labelWithString:@""];
    v.placeholderString = editable ? label : nil;
    [v setAccessibilityLabel:label];
    v.font = [NSFont systemFontOfSize:13]; v.lineBreakMode = NSLineBreakByTruncatingTail;
    [window.contentView addSubview:v]; return v;
}
- (NSButton *)button:(NSString *)title action:(SEL)selector {
    NSButton *b = [NSButton buttonWithTitle:title target:self action:selector];
    [window.contentView addSubview:b]; return b;
}
- (Class)windowClass { return ApronWindow.class; }
- (void)buildWindow {
    BOOL rust = apron_triage();
    window = [[[self windowClass] alloc] initWithContentRect:NSMakeRect(0,0,1036,708)
        styleMask:NSWindowStyleMaskTitled|NSWindowStyleMaskClosable|NSWindowStyleMaskResizable|NSWindowStyleMaskMiniaturizable
        backing:NSBackingStoreBuffered defer:NO];
    window.title = rust ? @"Relay   ·   Apron inbox" : @"Harbor   ·   Apron chat";
    window.releasedWhenClosed = NO;
    window.contentMinSize = NSMakeSize(770,536);
    window.contentView=[[Canvas alloc] initWithFrame:window.contentView.bounds];
    brand=[self field:@"Application" editable:NO];
    brand.stringValue=rust?@"✦   Relay":@"⚓︎   Harbor"; brand.textColor=NSColor.whiteColor;
    brand.font=[NSFont systemFontOfSize:24 weight:NSFontWeightBold];
    profileName=[self field:@"Profile" editable:NO]; section=[self field:@"Navigation" editable:NO];
    profileName.textColor=[NSColor.whiteColor colorWithAlphaComponent:.85];
    section.font=[NSFont systemFontOfSize:11 weight:NSFontWeightBold]; section.textColor=[NSColor.whiteColor colorWithAlphaComponent:.72];
    heading=[self field:@"View" editable:NO]; heading.font=[NSFont systemFontOfSize:23 weight:NSFontWeightBold];
    emptyIcon=[NSImageView new]; emptyIcon.imageScaling=NSImageScaleProportionallyUpOrDown;
    emptyIcon.contentTintColor=accent(); [window.contentView addSubview:emptyIcon];
    emptyTitle=[self field:@"Current view" editable:NO]; emptyTitle.alignment=NSTextAlignmentCenter;
    emptyTitle.font=[NSFont systemFontOfSize:22 weight:NSFontWeightSemibold];
    emptyHint=[self field:@"Next action" editable:NO]; emptyHint.alignment=NSTextAlignmentCenter;
    emptyHint.maximumNumberOfLines=2; emptyHint.lineBreakMode=NSLineBreakByWordWrapping;
    emptyHint.font=[NSFont systemFontOfSize:14]; emptyHint.textColor=NSColor.secondaryLabelColor;
    search=[NSSearchField new]; [search setAccessibilityLabel:@"Search loaded messages"];
    search.placeholderString=APRON_SLASH_SEARCH ? @"Search    /  or  ⌘F" : @"Search messages    ⌘F"; search.delegate=self; search.target=self; search.action=@selector(searchChanged:);
    search.sendsSearchStringImmediately=YES; search.recentsAutosaveName=nil;
    [window.contentView addSubview:search];
    search.toolTip=@"Search this view. Try user:@ada, room:#general, or a quoted room title.";
    jump=[self button:@"Open  ↩" action:@selector(openMessage:)];
    keyboard=[self button:@"Keys  ?" action:@selector(help:)];
    [keyboard setAccessibilityLabel:@"Keyboard shortcuts"];
    workflow=dict(core(@{@"profile":@YES})[@"profile"]);
    if (workflow.count) {
        NSString *label=str(workflow[@"label"]);
        window.title=[window.title stringByAppendingFormat:@"   ·   %@",label];
        focusFilter=[self button:label action:@selector(filterMessages:)];
        [focusFilter setButtonType:NSButtonTypePushOnPushOff];
        focusFilter.toolTip=[NSString stringWithFormat:@"Show messages containing %@ or %@. Press F from the list.",workflow[@"first"],workflow[@"second"]];
        [focusFilter setAccessibilityLabel:[@"Filter messages by " stringByAppendingString:label]];
        draftSuggestion=[self button:@"Quick draft  T" action:@selector(insertSuggestion:)];
        [draftSuggestion setAccessibilityLabel:@"Insert an editable reply without sending"];
        draftSuggestion.toolTip=str(workflow[@"draft"]);
    }
    undoResolve=[self button:@"Undo  U" action:@selector(undoResolve:)];
    undoResolve.toolTip=@"Restore the last locally resolved item";
    [window center];
    address=[self field:@"Server URL" editable:YES]; handle=[self field:@"Guest display name" editable:YES];
    token=[NSSecureTextField new]; token.placeholderString=@"Token (optional)";
    [token setAccessibilityLabel:@"Session token"]; [window.contentView addSubview:token];
    NSUserDefaults *prefs = NSUserDefaults.standardUserDefaults;
    address.stringValue = [prefs stringForKey:@"server"] ?: @""; address.placeholderString=@"Server or Apron link";
    handle.stringValue = [prefs stringForKey:@"name"] ?: (rust ? @"River" : @"Ada");
    signIn=[self button:@"Sign in with browser" action:@selector(signIn:)];
    safari=[self button:@"Sign in with Safari" action:@selector(signIn:)];
    safari.toolTip=@"Open Safari directly if your default browser doesn’t show the sign-in page.";
    signIn.toolTip=@"Use an existing account on this server. No invite or guest name needed.";
    restoreGuest=[self button:@"Restore guest draft" action:@selector(restoreGuest:)];
    restoreGuest.toolTip=@"Copy this room’s local guest draft here for review. Nothing is sent.";
    alternate=[self field:@"Other ways to connect" editable:NO];
    alternate.stringValue=@"GUEST OR TOKEN ACCESS";
    alternate.font=section.font; alternate.textColor=section.textColor;
    connect=[self button:@"Guest" action:@selector(toggle:)];
    forget=[self button:@"Forget" action:@selector(forget:)];
    status=[self field:@"Connection status" editable:NO];
    status.stringValue=@"Offline";
    status.textColor=NSColor.whiteColor; status.font=[NSFont systemFontOfSize:12 weight:NSFontWeightMedium];
    picker=[NSPopUpButton new]; picker.target=self; picker.action=@selector(switchRoom:);
    // Keep the selected room in the list. The popup describes the action,
    // including when the active room is below the visible part of the list.
    NSPopUpButtonCell *chooser=picker.cell;
    chooser.usesItemFromMenu=NO;
    chooser.menuItem=[[NSMenuItem alloc] initWithTitle:rust?@"Switch view    ⌘K":@"Switch room    ⌘K" action:nil keyEquivalent:@""];
    [picker setAccessibilityLabel:rust?@"Switch view":@"Switch room"];
    [window.contentView addSubview:picker];
    membership=[self button:@"Join" action:@selector(membership:)];
    privacy=[NSButton checkboxWithTitle:@"Private preview" target:self action:@selector(mask:)];
    privacy.state=APRON_PRIVATE_START ? NSControlStateValueOn : NSControlStateValueOff;
    privacy.toolTip=@"Hide names, message text and room identifiers while presenting. Draft text stays visible.";
    [window.contentView addSubview:privacy];
    sidebar=[NSView new];
    sidebar.hidden=YES;
    [window.contentView addSubview:sidebar];
    roomButtons=[NSStackView new]; roomButtons.orientation=NSUserInterfaceLayoutOrientationVertical;
    roomButtons.alignment=NSLayoutAttributeLeading; roomButtons.spacing=3; roomButtons.distribution=NSStackViewDistributionGravityAreas;
    [sidebar addSubview:roomButtons];
    people=[self field:@"Members" editable:NO];
    people.textColor=NSColor.secondaryLabelColor;
    table=[NSTableView new]; table.delegate=self; table.dataSource=self;
    table.target=self; table.doubleAction=@selector(openMessage:);
    table.headerView=nil; table.rowHeight=62; table.intercellSpacing=NSMakeSize(0,2);
    table.usesAlternatingRowBackgroundColors=NO; table.style=NSTableViewStylePlain;
    table.backgroundColor=NSColor.textBackgroundColor; table.intercellSpacing=NSMakeSize(0,4);
    table.selectionHighlightStyle=NSTableViewSelectionHighlightStyleRegular;
    [table setAccessibilityLabel:rust ? @"Triage inbox" : @"Room history"];
    NSTableColumn *column=[[NSTableColumn alloc] initWithIdentifier:@"message"];
    [table addTableColumn:column]; table.columnAutoresizingStyle=NSTableViewLastColumnOnlyAutoresizingStyle;
    scroller=[NSScrollView new]; scroller.documentView=table; scroller.hasVerticalScroller=YES;
    scroller.borderType=NSNoBorder; scroller.autohidesScrollers=YES;
    [window.contentView addSubview:scroller positioned:NSWindowBelow relativeTo:emptyIcon];
    context=[self field:@"Message context" editable:NO]; context.font=[NSFont systemFontOfSize:13 weight:NSFontWeightMedium];
    composer=[self field:@"Message" editable:YES]; composer.delegate=self;
    composer.font=[NSFont systemFontOfSize:APRON_TEXT_SIZE];
    composer.placeholderString=@"Write a message…";
    send=[self button:@"Send" action:@selector(send:)]; send.bezelColor=ink(); send.toolTip=@"Send (Return). Shift-Return adds a line.";
    reply=[self button:rust?@"Reply  R":@"Reply" action:@selector(reply:)];
    edit=[self button:@"Edit" action:@selector(edit:)];
    remove=[self button:@"Delete" action:@selector(remove:)];
    react=[self button:@"👍" action:@selector(react:)];
    resolve=[self button:@"Resolve  D" action:@selector(resolve:)]; resolve.hidden=!rust;
    for(NSView *v in @[address,handle,token,signIn,safari,connect,forget,privacy,picker]) v.appearance=[NSAppearance appearanceNamed:NSAppearanceNameDarkAqua];
    for(NSTextField *v in @[address,handle,token,composer]) { v.bezelStyle=NSTextFieldRoundedBezel; [(NSTextFieldCell *)v.cell setUsesSingleLineMode:v!=composer]; }
    NSMenu *reactions=[NSMenu new];
    for (NSString *emoji in @[@"👍",@"❤️",@"🎉",@"😂",@"👀",@"☕️"]) {
        NSMenuItem *choice=[reactions addItemWithTitle:emoji action:@selector(react:) keyEquivalent:@""];
        choice.target=self; choice.representedObject=emoji;
    }
    react.menu=reactions; react.toolTip=@"Thumbs up. Secondary click for more reactions.";
    [react setAccessibilityLabel:@"React with thumbs up. Secondary click for more reactions"]; resolve.toolTip=@"Dismiss only in your inbox";
    address.delegate=self; handle.delegate=self; token.delegate=self;
    address.toolTip=@"Paste a server hostname, secure WebSocket address or Apron room link.";
    [address setNextKeyView:signIn]; [signIn setNextKeyView:safari]; [safari setNextKeyView:handle]; [handle setNextKeyView:token]; [token setNextKeyView:connect];
    [connect setNextKeyView:picker]; [picker setNextKeyView:search];
    [search setNextKeyView:table]; [table setNextKeyView:composer];
    [composer setNextKeyView:send];
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(layout:) name:NSWindowDidResizeNotification object:window];
    [self layout:nil]; [self clear]; [self draw];
}
- (void)layout:(id)sender {
    NSSize size=window.contentView.bounds.size; CGFloat w=size.width,h=size.height;
    CGFloat x=244, main=w-x-20;
    brand.frame=NSMakeRect(20,h-52,181,33);
    profileName.frame=NSMakeRect(20,h-79,186,23);
    section.frame=NSMakeRect(20,h-118,184,23);
    address.frame=NSMakeRect(17,h-159,190,27); alternate.frame=NSMakeRect(20,h-283,185,23);
    handle.frame=NSMakeRect(17,h-315,190,27);
    token.frame=NSMakeRect(17,h-352,190,27);
    privacy.frame=NSMakeRect(18,61,184,23);
    status.frame=NSMakeRect(19,89,190,25);
    picker.frame=NSMakeRect(16,h-153,192,30);
    CGFloat extra=(externalAvailable || signingIn)?38:0;
    sidebar.frame=NSMakeRect(12,137+extra,200,h-304-extra);
    roomButtons.frame=NSMakeRect(0,0,200,h-304-extra);
    heading.frame=NSMakeRect(x,h-51,main-235,34);
    people.frame=NSMakeRect(x+1,h-74,main-106,21);
    membership.frame=NSMakeRect(w-110,h-78,88,27);
    search.frame=NSMakeRect(w-236,h-47,214,28);
    scroller.frame=NSMakeRect(x,135,main,h-234);
    table.tableColumns.firstObject.width=scroller.contentSize.width;
    CGFloat middle=NSMidY(scroller.frame);
    emptyIcon.frame=NSMakeRect(x+main/2-38,middle+24,76,65);
    emptyTitle.frame=NSMakeRect(x,middle-22,main,35);
    emptyHint.frame=NSMakeRect(x+4,middle-78,main-8,50);
    CGFloat gap=10, right=w-20;
    keyboard.frame=NSMakeRect(right-84,85,84,30);
    if (workflow.count) {
        focusFilter.frame=NSMakeRect(NSMinX(membership.frame)-gap-125,h-78,125,28);
        people.frame=NSMakeRect(x+1,h-74,NSMinX(focusFilter.frame)-x-gap-1,21);
        draftSuggestion.frame=NSMakeRect(NSMinX(keyboard.frame)-gap-123,85,123,30);
    }
    CGFloat edge=workflow.count?NSMinX(draftSuggestion.frame):NSMinX(keyboard.frame);
    jump.frame=NSMakeRect(edge-gap-102,85,102,30);
    send.frame=NSMakeRect(right-88,48,88,36);
    composer.frame=NSMakeRect(x,50,NSMinX(send.frame)-x-gap,33);
    reply.frame=NSMakeRect(x,12,82,30);
    edit.frame=NSMakeRect(NSMaxX(reply.frame)+gap,12,56,30);
    remove.frame=NSMakeRect(NSMaxX(edit.frame)+gap,12,72,30);
    react.frame=NSMakeRect(NSMaxX(remove.frame)+gap,12,48,30);
    resolve.frame=NSMakeRect(right-112,12,112,30);
    undoResolve.frame=NSMakeRect(NSMinX(resolve.frame)-gap-78,12,78,30);
    if (sender) [self draw];
    else if (state) [self controls]; // Recalculate the space left by the active jump and draft buttons.
    if (rows.count) [table noteHeightOfRowsWithIndexesChanged:[NSIndexSet indexSetWithIndexesInRange:NSMakeRange(0,rows.count)]];
}
- (void)help:(id)sender {
    NSAlert *help=[NSAlert new]; help.messageText=@"Keyboard shortcuts";
    help.informativeText=[@"⌘K    Choose a room\n⌘F    Filter this view by text, user:@ada or room:#general\n↩    Open a match or inbox item in its room\nO    Jump to the original of a reply\nEsc    Return to the previous view\n⌘[   ⌘]    Previous or next room\n⌘L    Focus the composer\n↑   ↓    Move through messages\nR    Reply from the list\n↩    Send     ⇧↩    New line\nEsc    Cancel reply or clear search\n" stringByAppendingString:
        apron_triage()?@"\nJ / K    Move in the inbox\nD    Resolve locally     U    Undo resolve":@""];
    if (APRON_SLASH_SEARCH) help.informativeText=[help.informativeText stringByAppendingString:@"\n/    Search from the message list"];
    if (workflow.count) help.informativeText=[help.informativeText stringByAppendingString:@"\nF    Toggle focus filter     T    Insert a draft"];
    [help beginSheetModalForWindow:window completionHandler:nil];
}
- (void)chooseRoom:(id)sender { if (!picker.hidden) [picker performClick:nil]; }
- (void)findText:(id)sender { if (search.enabled) [window makeFirstResponder:search]; }
- (void)focusComposer:(id)sender { if (composer.enabled) [window makeFirstResponder:composer]; }
- (void)stepRoom:(NSMenuItem *)sender {
    if (picker.hidden || !picker.numberOfItems) return;
    NSInteger count=picker.numberOfItems;
    [picker selectItemAtIndex:(picker.indexOfSelectedItem+sender.tag+count)%count];
    [self switchRoom:nil];
}
- (void)undoResolve:(id)sender {
    if (!undoResolve.enabled || !lastResolved) return;
    [resolved removeObject:lastResolved]; lastResolved=nil;
    [self save]; state=core(@{@"resolved":resolved,@"user":identity}); [self draw]; [window makeFirstResponder:table];
}
- (void)filterMessages:(id)sender {
    if (!focusFilter.enabled) return;
    [self draw]; [window makeFirstResponder:table];
}
- (void)insertSuggestion:(id)sender {
    if (!draftSuggestion.enabled || composer.stringValue.length) return;
    if (!mode.length) [self reply:nil];
    if (![mode isEqual:@"Reply"] || composer.stringValue.length) return;
    composer.stringValue=str(workflow[@"draft"]);
    [self remember]; [self controls]; [window makeFirstResponder:composer];
}
- (void)searchChanged:(id)sender { [self draw]; }
- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    [self buildWindow]; [window makeFirstResponder:address]; [window makeKeyAndOrderFront:nil]; [NSApp activateIgnoringOtherApps:YES];
}
- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)app { return YES; }
- (void)applicationWillTerminate:(NSNotification *)note { [self disconnect]; }
- (void)clear {
    returnPoint=nil; focusFilter.state=NSControlStateValueOff; search.stringValue=@""; lastResolved=nil; linkedRoom=nil;
    state=core(@{@"reset":@YES}); inbox=apron_triage(); room=@"general"; identity=@""; mode=@""; target=@"";
    useSafari=NO;
    readOnly=externalAvailable=browserAccount=signingIn=NO;
    guestScope=nil; redemption=nil; login=nil;
    activeDraft=nil; scope=nil; caps=@[]; available=@[]; rows=@[];
    knownRooms=[NSMutableOrderedSet orderedSet]; roomTitles=[NSMutableDictionary new];
    checkpoints=[NSMutableDictionary new]; recovering=[NSMutableDictionary new]; buffered=[NSMutableDictionary new]; awaitingRooms=NO;
    pending=[NSMutableDictionary new]; drafts=[NSMutableDictionary new]; resolved=[NSMutableArray new];
    composer.stringValue=@""; retryId=nil; retryPayload=nil; blockedUntil=0;
}
- (BOOL)masked { return privacy.state==NSControlStateValueOn; }
- (void)mask:(id)sender { returnPoint=nil; search.stringValue=@""; [self draw]; if (authorized) [self connectedStatus]; }
- (void)connectedStatus {
    [self refresh:readOnly?@"●   Read only":credential.length?@"●   Signed in":@"●   Guest"];
}
- (NSDictionary *)selected {
    NSInteger i=table.selectedRow;
    return i>=0 && i<rows.count ? rows[i] : @{};
}
- (NSString *)roomTitle:(NSString *)rid {
    NSString *name=str(roomTitles[rid]);
    return name.length ? name : rid;
}
- (NSTableRowView *)tableView:(NSTableView *)view rowViewForRow:(NSInteger)row {
    MessageRow *line=[view makeViewWithIdentifier:@"post" owner:self];
    if (!line) { line=[MessageRow new]; line.identifier=@"post"; }
    return line;
}
- (NSInteger)numberOfRowsInTableView:(NSTableView *)t { return rows.count; }
- (NSView *)tableView:(NSTableView *)t viewForTableColumn:(NSTableColumn *)column row:(NSInteger)i {
    NSDictionary *message=rows[i], *sender=dict(message[@"from"]), *body=dict(message[@"body"]);
    MessageLabel *view=[t makeViewWithIdentifier:@"bubble" owner:self];
    if (!view) {
        view=[MessageLabel wrappingLabelWithString:@""];
        view.identifier=@"bubble"; view.maximumNumberOfLines=0; view.selectable=YES;
    }
    if ([self masked]) {
        NSString *rid=str(message[@"room_id"]);
        NSString *tag=[[hashKey(rid) substringToIndex:4] uppercaseString];
        view.stringValue=[NSString stringWithFormat:@"  Room %@    ·    Message %ld\n  Content hidden in private preview",tag,(long)i+1];
        view.toolTip=nil; view.initial=nil; return view;
    }
    NSString *uid=str(sender[@"user_id"]), *name=str(sender[@"name"]);
    view.initial=letter(name.length?name:uid);
    NSArray *palette=@[accent(),NSColor.systemOrangeColor,NSColor.systemPinkColor,NSColor.systemBlueColor,NSColor.systemPurpleColor];
    view.tint=palette[strtoul([[hashKey(uid) substringToIndex:4] UTF8String],NULL,16)%palette.count];
    NSString *author=name.length && ![name isEqual:uid] ? [NSString stringWithFormat:@"%@ (@%@)",name,uid] : [@"@" stringByAppendingString:uid];
    NSString *identifier=str(message[@"message_id"]);
    NSString *prefix=[NSString stringWithFormat:@" %@%@  %@",
        apron_triage() ? [NSString stringWithFormat:@"#%@   ·   ",[self roomTitle:str(message[@"room_id"])]] : @"",
        author,str(dict(message[@"reply_to"])[@"message_id"]).length?@"↩ Reply":@""];
    NSMutableAttributedString *line=[[NSMutableAttributedString alloc] initWithString:prefix attributes:@{
        NSFontAttributeName:[NSFont systemFontOfSize:13 weight:NSFontWeightSemibold],
        NSForegroundColorAttributeName:accent()}];
    if (identifier.length==13 && [identifier rangeOfCharacterFromSet:NSCharacterSet.decimalDigitCharacterSet.invertedSet].location==NSNotFound) {
        NSDate *sent=[NSDate dateWithTimeIntervalSince1970:identifier.longLongValue/1000.0];
        BOOL today=[NSCalendar.currentCalendar isDateInToday:sent];
        NSString *time=[NSDateFormatter localizedStringFromDate:sent dateStyle:today?NSDateFormatterNoStyle:NSDateFormatterShortStyle timeStyle:NSDateFormatterShortStyle];
        [line appendAttributedString:[[NSAttributedString alloc] initWithString:[@"   " stringByAppendingString:time]
            attributes:@{NSFontAttributeName:[NSFont systemFontOfSize:12],NSForegroundColorAttributeName:NSColor.secondaryLabelColor}]];
    }
    NSString *parent=str(dict(message[@"reply_to"])[@"message_id"]);
    if (parent.length) {
        for (NSDictionary *earlier in rows) if ([earlier[@"room_id"] isEqual:message[@"room_id"]] && [str(earlier[@"message_id"]) isEqual:parent]) {
            NSString *quote=[str(dict(earlier[@"body"])[@"text"]) stringByReplacingOccurrencesOfString:@"\n" withString:@" "];
            if (quote.length>42) quote=[[quote substringWithRange:[quote rangeOfComposedCharacterSequencesForRange:NSMakeRange(0,42)]] stringByAppendingString:@"…"];
            [line appendAttributedString:[[NSAttributedString alloc] initWithString:[@"   “" stringByAppendingFormat:@"%@”",quote]
                attributes:@{NSFontAttributeName:[NSFont systemFontOfSize:12],NSForegroundColorAttributeName:NSColor.secondaryLabelColor}]];
            break;
        }
    }
    NSMutableString *text=[NSMutableString stringWithString:str(body[@"text"])];
    if (array(body[@"embeds"]).count) [text appendString:@"  [Unsupported attachment]"];
    for (id r in array(message[@"reactions"])) [text appendFormat:@"   %@ %lu",str(dict(r)[@"emoji"]),(unsigned long)array(dict(r)[@"user_ids"]).count];
    [line appendAttributedString:[[NSAttributedString alloc] initWithString:[@"\n " stringByAppendingString:text]
        attributes:@{NSFontAttributeName:[NSFont systemFontOfSize:APRON_TEXT_SIZE], NSForegroundColorAttributeName:NSColor.labelColor}]];
    if (highlight.length) {
        NSRange bodyRange=NSMakeRange(line.length-text.length,text.length);
        NSRange hit=[line.string rangeOfString:highlight options:NSCaseInsensitiveSearch|NSDiacriticInsensitiveSearch range:bodyRange];
        if (hit.length) [line addAttribute:NSBackgroundColorAttributeName value:[NSColor.systemYellowColor colorWithAlphaComponent:.4] range:hit];
    }
    NSMutableParagraphStyle *p=[NSMutableParagraphStyle new]; p.firstLineHeadIndent=46; p.headIndent=50;
    p.paragraphSpacing=4; p.paragraphSpacingBefore=2;
    [line addAttribute:NSParagraphStyleAttributeName value:p range:NSMakeRange(0,line.length)];
    view.attributedStringValue=line; view.toolTip=text;
    return view;
}
- (void)updateChrome {
    BOOL private=[self masked], searching=search.stringValue.length && !private;
    NSString *title=private?@"Private preview":inbox?@"Unread inbox":[self roomTitle:room];
    BOOL outside=[available containsObject:room] && !inbox;
    BOOL waiting=connected && (!authorized || awaitingRooms || recovering[room]);
    heading.stringValue=connected?title:(apron_triage()?@"Apron inbox":@"Apron chat");
    profileName.stringValue=!connected?@"Native client for Apron":private?@"Private session":
        [NSString stringWithFormat:@"%@   ·   %@",username,endpoint(endpointString).host ?: @"Local"];
    profileName.toolTip=private?nil:profileName.stringValue;
    section.stringValue=connected?(apron_triage()?@"VIEWS":@"ROOMS"):@"JOIN A SERVER";
    address.hidden=token.hidden=handle.hidden=alternate.hidden=connected;
    CGFloat y=connected?15:window.contentView.bounds.size.height-397;
    connect.frame=NSMakeRect(16,y,108,34);
    forget.frame=NSMakeRect(NSMaxX(connect.frame)+10,y,74,34);
    signIn.hidden=connected && (!authorized || !externalAvailable || credential.length);
    signIn.enabled=!signIn.hidden && !token.stringValue.length && !pending[@"sending"];
    signIn.frame=NSMakeRect(16,connected?127:y+192,192,34);
    safari.hidden=connected && (!login || useSafari);
    safari.enabled=!safari.hidden && !token.stringValue.length;
    safari.frame=NSMakeRect(16,connected?127:y+153,192,34);
    signIn.bezelColor=ink();
    connect.bezelColor=nil;
    picker.hidden=sidebar.hidden=!connected;
    privacy.hidden=!connected;
    membership.hidden=!authorized || inbox || ![caps containsObject:@"rooms"];
    search.enabled=authorized&&!private;
    if (workflow.count) {
        focusFilter.hidden=draftSuggestion.hidden=!authorized;
        focusFilter.enabled=authorized&&!private&&!mode.length;
        draftSuggestion.enabled=authorized&&!private&&!composer.stringValue.length &&
            (mode.length ? [mode isEqual:@"Reply"] : reply.enabled);
        draftSuggestion.toolTip=private?nil:str(workflow[@"draft"]);
        if (focusFilter.state==NSControlStateValueOn && !private) {
            heading.stringValue=[NSString stringWithFormat:@"%@   ·   %@",workflow[@"label"],title];
        }
    }
    search.hidden=!connected;
    people.hidden=!connected;
    if (!connected) people.stringValue=@"";
    context.stringValue=!connected?@"Enter a server or paste a link.apron.chat room link":context.stringValue;
    if (private && connected) context.stringValue=@"Private preview   ·   Sending paused";
    if (searching) context.stringValue=[NSString stringWithFormat:@"%ld %@   ·   Esc to clear",(long)rows.count,rows.count==1?@"match":@"matches"];
    BOOL opening=inbox || searching || focusFilter.state;
    jump.hidden=!authorized || private || mode.length || (!returnPoint && (!rows.count ||
        (!opening && !str(dict([self selected][@"reply_to"])[@"message_id"]).length)));
    jump.enabled=returnPoint || [self selected].count;
    jump.title=returnPoint?@"Back  Esc":opening?@"Open  ↩":@"Original  O";
    jump.toolTip=returnPoint?@"Return to the previous selection":opening?@"Show this message in its room":@"Show the message this replies to";
    CGFloat edge=!jump.hidden?NSMinX(jump.frame):workflow.count?NSMinX(draftSuggestion.frame):NSMinX(keyboard.frame);
    context.frame=NSMakeRect(245,89,MAX(0,edge-255),22);
    if (inbox && connected && !private && !searching && !mode.length && NSWidth(context.frame)<240)
        context.stringValue=@"J/K Move   R Reply";
    undoResolve.hidden=!inbox || !lastResolved;
    undoResolve.enabled=inbox && lastResolved && !mode.length && !private;
    resolve.hidden=!inbox;
    reply.hidden=edit.hidden=remove.hidden=react.hidden=!connected || !rows.count;
    edit.hidden=remove.hidden=edit.hidden || ![caps containsObject:@"edit"];
    react.hidden=react.hidden || private || ![caps containsObject:@"reactions"];
    resolve.hidden=resolve.hidden || !connected || !rows.count;
    if (authorized && readOnly && !private)
        context.stringValue=signIn.hidden?@"Read only · Posting disabled":@"Read only · Sign in to post";
    restoreGuest.hidden=!(authorized && browserAccount && !private && !inbox && !mode.length && !outside &&
        !searching && !composer.stringValue.length && [self guestDraft].length);
    restoreGuest.frame=NSMakeRect(244,85,MIN(170,NSWidth(context.frame)),30);
    context.hidden=!restoreGuest.hidden;
    composer.placeholderString=private?@"Private preview · sending paused":!authorized?@"Connect to start writing":readOnly?@"Read only · Drafts stay on this Mac":outside?@"Join this room to post":inbox&&!mode.length?@"Select a message and press R to reply":
        [NSString stringWithFormat:@"%@ %@…",mode.length?mode:@"Message",title];
    if (([status.stringValue containsString:@"failed"] || [status.stringValue hasPrefix:@"Post denied"]) && !private)
        context.stringValue=status.stringValue;
    if (mode.length && !private) {
        for (NSDictionary *message in rows) if ([message[@"room_id"] isEqual:room] && [str(message[@"message_id"]) isEqual:target]) {
            context.stringValue=[NSString stringWithFormat:@"%@   ·   %@   ·   Esc to cancel",mode,str(dict(message[@"body"])[@"text"])];
            break;
        }
    }
    BOOL empty=!rows.count;
    scroller.hidden=!connected;
    emptyTitle.hidden=emptyHint.hidden=emptyIcon.hidden=!empty;
    if (empty) {
        BOOL focused=focusFilter.state==NSControlStateValueOn&&!private;
        NSString *symbol=searching||focused?@"magnifyingglass":waiting?@"arrow.triangle.2.circlepath":!connected?
            (apron_triage()?@"tray.2.fill":@"sailboat.fill"):outside?@"person.badge.plus":inbox?@"checkmark.circle.fill":@"bubble.left.and.bubble.right.fill";
        emptyIcon.image=[NSImage imageWithSystemSymbolName:symbol accessibilityDescription:nil];
        emptyTitle.stringValue=searching||focused?@"No matches":waiting?@"Catching up…":!connected?
            (apron_triage()?@"Welcome to Relay":@"Welcome to Harbor"):outside?@"Room available":inbox?@"All caught up":@"No messages yet";
        emptyHint.stringValue=focused&&!searching?@"Turn off the filter to see every message.":searching?@"Try another name or phrase, or press Esc to clear the search.":waiting?
            (signingIn?@"Complete sign-in in your browser. Your drafts are safe.":@"Waiting for the server. Your drafts are safe."):!connected?
            @"Enter your server and sign in with your existing account.\nGuest access may be read only.":
            outside?@"Select Join to read and send messages.":inbox?@"New messages from your rooms will appear here.":@"Start the conversation below.";
    }
    if (!connected && status.stringValue.length>24) context.stringValue=status.stringValue;
    status.toolTip=status.stringValue;
}
- (CGFloat)tableView:(NSTableView *)view heightOfRow:(NSInteger)i {
    if ([self masked] || i<0 || i>=rows.count) return 60;
    NSString *text=str(dict(rows[i][@"body"])[@"text"]);
    CGFloat width=MAX(180,scroller.contentSize.width-74);
    NSRect bounds=[text boundingRectWithSize:NSMakeSize(width,240) options:NSStringDrawingUsesLineFragmentOrigin
        attributes:@{NSFontAttributeName:[NSFont systemFontOfSize:APRON_TEXT_SIZE]}];
    return MAX(APRON_TEXT_SIZE+46,ceil(bounds.size.height)+42)+(array(rows[i][@"reactions"]).count?17:0)+(dict(rows[i][@"reply_to"]).count?20:0);
}

- (void)tableViewSelectionDidChange:(NSNotification *)note { if(!rendering) [self controls]; }
- (void)controls {
    NSDictionary *m=[self selected]; BOOL selected=m.count>0;
    BOOL own=selected && [str(dict(m[@"from"])[@"user_id"]) isEqual:identity];
    BOOL pendingSend=[str(dict(pending[str(pending[@"sending"])])[@"text"]) isEqual:composer.stringValue] && pending[@"sending"];
    BOOL ready=authorized && !readOnly && !pendingSend && NSDate.date.timeIntervalSince1970 >= blockedUntil;
    BOOL outside=[available containsObject:room] && !inbox;
    connect.title=connected?(signingIn?@"Cancel":@"Disconnect"):token.stringValue.length?@"Use token":@"Guest";
    handle.enabled=address.enabled=token.enabled=!connected;
    membership.enabled=authorized && !readOnly && ![self masked] && [caps containsObject:@"rooms"] && !inbox;
    membership.title=outside?@"Join":@"Leave";
    reply.enabled=ready && selected && ![self masked]; resolve.enabled=selected&&inbox && ![self masked];
    edit.enabled=remove.enabled=ready && ![self masked] && own && [caps containsObject:@"edit"];
    react.enabled=ready && ![self masked] && selected && [caps containsObject:@"reactions"];
    send.enabled=ready && ![self masked] && !outside && (!inbox || mode.length);
    composer.enabled=scope && !outside && (!inbox || mode.length) && ![self masked];
    NSString *display=[self masked]?@"private":[self roomTitle:room];
    context.stringValue=mode.length?[NSString stringWithFormat:@"%@ #%@   ·   Esc to cancel",mode,display]:
        inbox?@"J / K   Move     R   Reply     D   Resolve":[NSString stringWithFormat:@"#%@   ·   %ld %@",display,(long)rows.count,rows.count==1?@"message":@"messages"];
    [self updateChrome];
}
- (void)draw {
    NSString *selected=str([self selected][@"message_id"]), *selectedRoom=str([self selected][@"room_id"]);
    NSInteger index=table.selectedRow;
    NSMutableArray *next=[NSMutableArray new];
    rendering=YES; [picker removeAllItems];
    if (apron_triage()) [picker addItemWithTitle:@"Unread inbox"];
    NSMutableOrderedSet *rooms=[NSMutableOrderedSet orderedSet];
    people.stringValue=@"";
    for (NSDictionary *r in state[@"rooms"]) {
        NSString *rid=r[@"room_id"];
        [rooms addObject:rid];
        if ([rid isEqual:room]) {
            NSMutableArray *members=[NSMutableArray new];
            for (id u in array(r[@"members"])) [members addObject:str(dict(u)[@"name"]).length?str(dict(u)[@"name"]):str(dict(u)[@"user_id"])];
            people.stringValue=[members componentsJoinedByString:@"  ·  "];
            if (!inbox) for (NSDictionary *m in r[@"messages"]) if (![m[@"deleted"] isEqual:@YES]) [next addObject:m];
        }
    }
    [knownRooms addObjectsFromArray:rooms.array];
    if (![caps containsObject:@"rooms"] || !knownRooms.count) [knownRooms addObject:room];
    [rooms addObjectsFromArray:knownRooms.array]; [rooms addObject:room]; [rooms addObjectsFromArray:available];
    for (NSView *v in roomButtons.arrangedSubviews.copy) [v removeFromSuperview];
    if ([self masked]) people.stringValue=@"";
    NSInteger order=0;
    NSCountedSet *unread=[NSCountedSet new];
    if (apron_triage() && ![self masked]) for (NSDictionary *m in array(state[@"inbox"])) [unread addObject:str(m[@"room_id"])];
    if (apron_triage()) {
        RoomChoice *item=[RoomChoice buttonWithTitle:@"✦   Unread inbox" target:self action:@selector(sidebar:)];
        item.current=inbox; item.tag=0; item.bordered=NO;
        [item.widthAnchor constraintEqualToConstant:200].active=YES; [item.heightAnchor constraintEqualToConstant:34].active=YES;
        [roomButtons addView:item inGravity:NSStackViewGravityTop]; order++;
    }
    NSCountedSet *counts=[NSCountedSet new];
    for (NSString *rid in rooms) [counts addObject:[self roomTitle:rid]];
    for (NSString *rid in rooms) {
        NSString *display=[self roomTitle:rid];
        if ([counts countForObject:display]>1) display=[NSString stringWithFormat:@"%@ · %@",display,rid];
        NSString *title=[self masked]?[NSString stringWithFormat:@"Room %@",[[hashKey(rid) substringToIndex:4] uppercaseString]]:[@"# " stringByAppendingString:display];
        NSMenuItem *entry=[[NSMenuItem alloc] initWithTitle:title action:nil keyEquivalent:@""];
        entry.representedObject=rid; [picker.menu addItem:entry];
        if (order<MAX(1,floor(sidebar.frame.size.height/37))) {
            RoomChoice *item=[RoomChoice buttonWithTitle:title target:self action:@selector(sidebar:)];
            item.tag=picker.numberOfItems-1; item.alignment=NSTextAlignmentLeft;
            item.unreadCount=[unread countForObject:rid];
            item.bordered=NO; item.current=!inbox && [rid isEqual:room]; item.toolTip=title;
            [item.widthAnchor constraintEqualToConstant:200].active=YES;
            [item.heightAnchor constraintEqualToConstant:34].active=YES;
            [roomButtons addView:item inGravity:NSStackViewGravityTop]; order++;
        }
    }
    [picker selectItemAtIndex:inbox ? 0 : [rooms indexOfObject:room]+(apron_triage()?1:0)];
    if (inbox) {
        [next addObjectsFromArray:array(state[@"inbox"])];
        people.stringValue=[NSString stringWithFormat:@"%lu unread   ·   All joined rooms",(unsigned long)next.count];
    }
    if (focusFilter.state==NSControlStateValueOn && ![self masked]) {
        // A multi-room inbox can contain the same message ID twice. Scope the
        // selection to this display pass and give the filter only the text.
        NSMutableArray *candidates=[NSMutableArray new];
        for (NSDictionary *row in next) {
            [candidates addObject:@{@"message_id":@(candidates.count).stringValue,
                @"body":@{@"text":str(dict(row[@"body"])[@"text"])}}];
        }
        NSSet *matches=[NSSet setWithArray:array(core(@{@"focus":candidates})[@"ids"])];
        NSIndexSet *keep=[next indexesOfObjectsPassingTest:^BOOL(id row,NSUInteger i,BOOL *stop) {
            return [matches containsObject:@(i).stringValue];
        }];
        next=[[next objectsAtIndexes:keep] mutableCopy];
        if(inbox) people.stringValue=[NSString stringWithFormat:@"%lu matching unread",(unsigned long)next.count];
    }
    highlight=nil;
    if (search.stringValue.length && ![self masked]) {
        LocalQuery *query=[[LocalQuery alloc] initWithText:search.stringValue];
        highlight=query.phrase;
        [next filterUsingPredicate:[NSPredicate predicateWithBlock:^BOOL(NSDictionary *m,NSDictionary *bindings) {
            return [query matches:m title:[self roomTitle:str(m[@"room_id"])]];
        }]];
    }
    BOOL grew=next.count>rows.count;
    rows=next; [table reloadData];
    NSInteger focus=-1;
    for (NSInteger i=0;i<rows.count;i++) if([rows[i][@"room_id"] isEqual:selectedRoom] && [rows[i][@"message_id"] isEqual:selected]) focus=i;
    if (focus<0 && rows.count && search.stringValue.length) focus=0;
    if (focus<0 && rows.count && inbox) focus=MAX(0,MIN(index,(NSInteger)rows.count-1));
    if (focus<0) [table deselectAll:nil];
    if (focus>=0) [table selectRowIndexes:[NSIndexSet indexSetWithIndex:focus] byExtendingSelection:NO];
    if (focus>=0 && search.stringValue.length) [table scrollRowToVisible:focus];
    else if (grew && !inbox && !selected.length) [table scrollRowToVisible:rows.count-1];
    rendering=NO; [self controls];
}
- (NSString *)guestDraft {
    if (!guestScope || !activeDraft) return @"";
    return str(dict(dict([NSUserDefaults.standardUserDefaults objectForKey:guestScope])[@"drafts"])[activeDraft]);
}
- (void)restoreGuest:(id)sender {
    if (restoreGuest.hidden || !browserAccount || composer.stringValue.length) return;
    composer.stringValue=[self guestDraft];
    [self remember]; [self controls]; [window makeFirstResponder:composer];
}
- (void)loadDrafts {
    NSDictionary *saved=dict([NSUserDefaults.standardUserDefaults objectForKey:scope]);
    drafts=[dict(saved[@"drafts"]) mutableCopy]; resolved=[array(saved[@"resolved"]) mutableCopy];
    [self restore];
}
- (void)updateAccount:(NSDictionary *)you {
    id write=dict(dict(you[@"ext"])[@"permissions"])[@"write"];
    // ext:permissions defaults to true when absent. Malformed grants never enable writes.
    readOnly=write && write!=(__bridge id)kCFBooleanTrue;
    if (credential.length) {
        NSString *name=str(you[@"name"]);
        username=name.length && ![name isEqual:identity] ? [NSString stringWithFormat:@"%@ (@%@)",name,identity] :
            [@"@" stringByAppendingString:identity];
    }
}
- (ASPresentationAnchor)presentationAnchorForWebAuthenticationSession:(ASWebAuthenticationSession *)session {
    return window;
}
- (BOOL)presentLogin:(NSURL *)url completion:(ASWebAuthenticationSessionCompletionHandler)completion {
    // AuthenticationServices pulls in the system WebKit stack. Keep ordinary
    // native launch, guest chats and token reconnects free of that dependency.
    NSBundle *services=[NSBundle bundleWithPath:@"/System/Library/Frameworks/AuthenticationServices.framework"];
    Class sessionClass=[services classNamed:@"ASWebAuthenticationSession"];
    if (!sessionClass) return NO;
    browser=[(ASWebAuthenticationSession *)[sessionClass alloc] initWithURL:url callbackURLScheme:clientID
                                         completionHandler:^(NSURL *callback,NSError *error) {
        dispatch_async(dispatch_get_main_queue(), ^{ completion(callback,error); });
    }];
    browser.presentationContextProvider=self;
    return [browser start];
}
- (void)launchSafari:(NSURL *)url completion:(void (^)(NSError *))completion {
    NSURL *app=[NSURL fileURLWithPath:@"/Applications/Safari.app" isDirectory:YES];
    NSWorkspaceOpenConfiguration *config=[NSWorkspaceOpenConfiguration configuration];
    config.activates=YES;
    [NSWorkspace.sharedWorkspace openURLs:@[url] withApplicationAtURL:app configuration:config
                      completionHandler:^(NSRunningApplication *application,NSError *error) {
        dispatch_async(dispatch_get_main_queue(),^{ completion(error); });
    }];
}
- (void)startLogin:(NSDictionary *)external {
    // The code is redeemable on a new connection. Never send it on the guest
    // connection, where Apron would treat this as linking an identity.
    [self closeSocket];
    if (useSafari && !(localReturn=[LocalReturn new])) {
        [self disconnect]; [self refresh:@"Could not start local sign-in"]; return;
    }
    login=[[BrowserLogin alloc] initWithServer:endpoint(endpointString) external:external redirect:localReturn.redirect ?: redirectURI];
    if (!login) { [self disconnect]; [self refresh:@"Invalid sign-in page"]; return; }
    [self refresh:useSafari?@"Waiting for Safari…":@"Waiting for browser…"];
    BrowserLogin *attempt=login;
    __weak Client *weakSelf=self;
    ASWebAuthenticationSessionCompletionHandler finish=^(NSURL *callback,NSError *error) {
        Client *client=weakSelf;
        if (!client || client->login!=attempt) return;
        [client->localReturn stop]; client->localReturn=nil;
        client->login=nil; client->browser=nil;
        client->redemption=error ? nil : [attempt redeem:callback];
        if (!client->redemption) {
            BOOL canceled=attempt.declined || (!client->useSafari && error.code==ASWebAuthenticationSessionErrorCodeCanceledLogin);
            NSString *message=canceled?@"Sign-in canceled":!error?@"Invalid sign-in reply · Start again":
                client->useSafari?@"Could not open Safari":@"Browser unavailable · Try Safari";
            [client disconnect]; [client refresh:message];
            return;
        }
        if (client->useSafari) [NSApp activateIgnoringOtherApps:YES];
        [client openSocket];
    };
    __weak BrowserLogin *pendingLogin=attempt;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW,5*60*NSEC_PER_SEC),dispatch_get_main_queue(),^{
        Client *client=weakSelf;
        if (client && client->login && client->login==pendingLogin) {
            [client disconnect]; [client refresh:@"Sign-in expired · Try again"];
        }
    });
    if (useSafari) {
        [localReturn listenForState:attempt.state completion:^(NSURL *callback){ finish(callback,nil); }];
        [self launchSafari:attempt.url completion:^(NSError *error){
            if (error) finish(nil,error);
        }];
    } else if (![self presentLogin:login.url completion:finish]) {
        [self disconnect]; [self refresh:@"Could not open browser · Try Safari"];
    }
}
- (void)signIn:(id)sender {
    NSButton *button=sender==safari?safari:signIn;
    if (!button.enabled || button.hidden || token.stringValue.length) return;
    NSDictionary *link=roomLink([address.stringValue stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet]);
    NSURL *url=endpoint(link[@"server"] ?: address.stringValue);
    if (![url.scheme isEqual:@"wss"]) { [self refresh:@"Enter a secure WSS server to sign in."]; return; }
    NSString *destination=signingIn?linkedRoom:connected && !inbox ? room : link[@"room"];
    [self disconnect];
    address.stringValue=endpointString=url.absoluteString;
    username=@"Signing in…"; signingIn=YES; useSafari=button==safari;
    guestScope=[self profile];
    [NSUserDefaults.standardUserDefaults setObject:endpointString forKey:@"server"];
    linkedRoom=destination;
    [self openSocket];
}
- (void)save {
    if (!scope) return;
    [NSUserDefaults.standardUserDefaults setObject:@{@"drafts":drafts,@"resolved":resolved} forKey:scope];
}
- (void)remember {
    if (activeDraft) {
        if (composer.stringValue.length) drafts[activeDraft]=composer.stringValue;
        else [drafts removeObjectForKey:activeDraft];
        [self save];
    }
}
- (void)restore {
    activeDraft=hashKey([NSString stringWithFormat:@"%lu:%@/%@/%@",(unsigned long)room.length,room,mode,target]);
    composer.stringValue=str(drafts[activeDraft]);
}
- (void)controlTextDidChange:(NSNotification *)note { if(note.object==search){ [self draw]; return; } [self remember]; [self controls]; }
- (void)cancel {
    [self remember]; target=@""; mode=@"";
    if(inbox) room=@"general";
    [self restore]; [self controls]; [window makeFirstResponder:table];
}
- (BOOL)control:(NSControl *)control textView:(NSTextView *)textView doCommandBySelector:(SEL)sel {
    if (control==address || control==handle || control==token) {
        if(sel!=@selector(insertNewline:)) return NO;
        if (control==address && signIn.enabled && ![endpoint(address.stringValue).scheme isEqual:@"ws"])
            [self signIn:signIn];
        else [self toggle:nil];
        return YES;
    }
    if (control==search) {
        if (sel==@selector(cancelOperation:)) { search.stringValue=@""; [self draw]; [window makeFirstResponder:table]; return YES; }
        if (sel==@selector(insertNewline:) && rows.count) {
            [window makeFirstResponder:table];
            if (table.selectedRow<0) [table selectRowIndexes:[NSIndexSet indexSetWithIndex:0] byExtendingSelection:NO];
            [self openMessage:search]; return YES;
        }
        return NO;
    }
    if (sel==@selector(cancelOperation:)) {
        if (returnPoint && !mode.length) [self openMessage:jump]; else [self cancel];
        return YES;
    }
    if (sel==@selector(insertNewline:)) {
        if (NSApp.currentEvent.modifierFlags & NSEventModifierFlagShift) [textView insertNewlineIgnoringFieldEditor:nil];
        else [self send:nil];
        return YES;
    }
    return NO;
}
// A one-level return point is session-local and never saves message bodies.
- (void)showLocation:(NSDictionary *)place {
    [self remember];
    inbox=[place[@"inbox"] boolValue]; room=place[@"view"];
    search.stringValue=place[@"query"]; focusFilter.state=[place[@"focus"] integerValue];
    [self restore]; [self draw];
    [window makeFirstResponder:table];
    for (NSInteger i=0;i<rows.count;i++) {
        if ([rows[i][@"room_id"] isEqual:place[@"rid"]] && [rows[i][@"message_id"] isEqual:place[@"mid"]]) {
            [table selectRowIndexes:[NSIndexSet indexSetWithIndex:i] byExtendingSelection:NO];
            [table scrollRowToVisible:i]; return;
        }
    }
    [table deselectAll:nil]; context.stringValue=@"Message no longer available";
}
- (void)openMessage:(id)sender {
    if (!authorized || [self masked] || mode.length || (sender==table && table.clickedRow<0)) return;
    if (sender==jump && returnPoint) {
        NSDictionary *back=returnPoint; returnPoint=nil; [self showLocation:back]; return;
    }
    NSDictionary *row=[self selected];
    if (!row.count) return;
    NSString *rid=str(row[@"room_id"]), *mid=str(row[@"message_id"]);
    BOOL original=sender==nil || !(inbox || search.stringValue.length || focusFilter.state);
    NSString *destination=original?str(dict(row[@"reply_to"])[@"message_id"]):mid;
    if (!destination.length) return;
    BOOL found=NO;
    for (NSDictionary *r in state[@"rooms"]) if ([r[@"room_id"] isEqual:rid])
        for (NSDictionary *m in array(r[@"messages"])) if ([m[@"message_id"] isEqual:destination] && ![m[@"deleted"] isEqual:@YES]) { found=YES; break; }
    if (!found || [available containsObject:rid]) { context.stringValue=@"Original unavailable in this room"; return; }
    if (!returnPoint) returnPoint=@{@"view":room,@"inbox":@(inbox),@"query":search.stringValue,
        @"focus":@(focusFilter.state),@"rid":rid,@"mid":mid};
    [self showLocation:@{@"view":rid,@"query":@"",@"rid":rid,@"mid":destination}];
}
- (void)sidebar:(NSButton *)sender {
    [picker selectItemAtIndex:sender.tag]; [self switchRoom:sender];
}
- (void)switchRoom:(id)sender {
    returnPoint=nil; [self remember]; search.stringValue=@"";
    inbox=apron_triage() && picker.indexOfSelectedItem==0;
    room=inbox?@"general":str(picker.selectedItem.representedObject);
    target=@""; mode=@""; [self restore]; [self draw];
    if (inbox) [window makeFirstResponder:table];
}
- (void)membership:(id)sender {
    if (membership.enabled) [self request:[available containsObject:room]?@"room_join":@"room_leave" params:@{@"room_id":room}];
}
- (void)compose:(NSString *)action {
    NSDictionary *msg=[self selected]; if(!msg.count) return;
    [self remember]; room=msg[@"room_id"]; target=msg[@"message_id"]; mode=action;
    [self restore];
    if ([mode isEqual:@"Edit"] && !composer.stringValue.length) composer.stringValue=str(dict(msg[@"body"])[@"text"]);
    [self controls]; [window makeFirstResponder:composer];
}
- (void)reply:(id)sender { if (reply.enabled) [self compose:@"Reply"]; }
- (void)edit:(id)sender { if (edit.enabled) [self compose:@"Edit"]; }
- (void)remove:(id)sender {
    if (!remove.enabled) return;
    NSDictionary *msg=[self selected];
    NSAlert *alert=[NSAlert new]; alert.messageText=@"Delete this message?";
    [alert addButtonWithTitle:@"Cancel"]; [alert addButtonWithTitle:@"Delete"];
    if ([alert runModal]==NSAlertSecondButtonReturn)
        [self request:@"message" params:@{@"room_id":msg[@"room_id"],@"message_id":msg[@"message_id"],@"deleted":@YES}];
}
- (void)react:(id)sender {
    if (!react.enabled) return;
    NSDictionary *m=[self selected];
    NSMutableSet *set=[NSMutableSet new];
    for (NSDictionary *r in array(m[@"reactions"])) if ([array(dict(r)[@"user_ids"]) containsObject:identity] && str(dict(r)[@"emoji"]).length) [set addObject:r[@"emoji"]];
    NSString *emoji=[sender isKindOfClass:NSMenuItem.class] ? str([sender representedObject]) : @"👍";
    if (!emoji.length) return;
    if ([set containsObject:emoji]) [set removeObject:emoji]; else [set addObject:emoji];
    [self request:@"reactions" params:@{@"message_id":m[@"message_id"],@"emojis":set.allObjects}];
}
- (void)resolve:(id)sender {
    if (!resolve.enabled || mode.length) return;
    NSString *mid=[self selected][@"message_id"];
    if (!mid) return;
    lastResolved=mid; [resolved addObject:mid]; [self save];
    state=core(@{@"resolved":resolved,@"user":identity}); [self draw]; [window makeFirstResponder:table];
}
- (BOOL)shortcut:(NSString *)key {
    if (!authorized || mode.length || window.firstResponder!=table || [self masked]) return NO;
    if (APRON_SLASH_SEARCH && [key isEqual:@"/"] && search.enabled) {
        [self findText:nil]; return YES;
    }
    if ([key isEqual:@"f"] && focusFilter.enabled) {
        focusFilter.state=focusFilter.state==NSControlStateValueOn?NSControlStateValueOff:NSControlStateValueOn;
        [self filterMessages:nil]; return YES;
    }
    if ([key isEqual:@"t"] && draftSuggestion.enabled) { [self insertSuggestion:nil]; return YES; }
    if ([key isEqual:@"?"]) { [self help:nil]; return YES; }
    if ([key isEqual:@"u"] && inbox) { [self undoResolve:nil]; return YES; }
    if ([key isEqual:@"\033"] && search.stringValue.length) { search.stringValue=@""; [self draw]; return YES; }
    if ([key isEqual:@"\033"] && returnPoint) { [self openMessage:jump]; return YES; }
    if ([key isEqual:@"o"]) { [self openMessage:nil]; return YES; }
    if ([key isEqual:@"\r"] && table.selectedRow>=0) { [self openMessage:self]; return YES; }
    if (!inbox && ![key isEqual:@"r"]) return NO;
    if ([key isEqual:@"r"]) { [self reply:nil]; return YES; }
    if ([key isEqual:@"d"]) { [self resolve:nil]; return YES; }
    if (rows.count && ([key isEqual:@"j"] || [key isEqual:@"k"])) {
        NSInteger i=[core(@{@"key":key,@"index":@(table.selectedRow)})[@"index"] integerValue];
        if (search.stringValue.length || focusFilter.state==NSControlStateValueOn) i=MIN((NSInteger)rows.count-1,MAX(0,table.selectedRow+([key isEqual:@"j"]?1:-1)));
        if (i>=0 && i<rows.count) {
            [table selectRowIndexes:[NSIndexSet indexSetWithIndex:i] byExtendingSelection:NO]; [table scrollRowToVisible:i];
        }
        return YES;
    }
    return NO;
}
- (void)refresh:(NSString *)message {
    status.stringValue=message; [self controls];
}
- (void)send:(id)sender {
    if (readOnly) { [self remember]; [self refresh:@"Read only · Draft kept"]; return; }
    NSString *text=composer.stringValue;
    if (!send.enabled || ![text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].length) return;
    if ([text lengthOfBytesUsingEncoding:NSUTF8StringEncoding]>65536) { [self refresh:@"Message exceeds 64 KiB."]; return; }
    [self remember];
    NSDictionary *payload=core(@{@"compose":text, @"mode":mode, @"target":target, @"room":[caps containsObject:@"rooms"]?room:@""})[@"request"];
    if (!payload) return;
    NSString *rid=[self request:@"message" params:payload];
    if (rid) {
        pending[@"sending"]=rid; pending[rid]=@{@"method":@"message",@"draft":activeDraft,@"text":text};
        [self refresh:@"Sending…"];
    }
}
- (NSString *)request:(NSString *)method params:(NSDictionary *)params {
    if (!socket || (!authorized && ![method isEqual:@"auth"])) return nil;
    if (readOnly && ![@[@"auth",@"room_list",@"history"] containsObject:method]) return nil;
    NSString *rid=NSUUID.UUID.UUIDString;
    if ([method isEqual:@"message"] && !params[@"deleted"]) {
        if ([params isEqual:retryPayload] && retryId && [lastRetry timeIntervalSinceNow]>-90) rid=retryId;
        retryId=rid; retryPayload=params; lastRetry=NSDate.date;
    }
    pending[rid]=@{@"method":method,@"room":str(params[@"room_id"]),@"after":str(params[@"after"])};
    NSString *wire=[[NSString alloc] initWithData:json(@{@"id":rid,@"method":method,@"params":params}) encoding:NSUTF8StringEncoding];
    NSURLSessionWebSocketTask *current=socket;
    [current sendMessage:[[NSURLSessionWebSocketMessage alloc] initWithString:wire] completionHandler:^(NSError *err){
        if (err) dispatch_async(dispatch_get_main_queue(), ^{if (self->socket==current) [self retry];});
    }];
    return rid;
}
- (void)consume:(NSDictionary *)frame {
    NSString *method=str(frame[@"method"]), *rid=str(frame[@"id"]);
    NSDictionary *params=dict(frame[@"params"]), *result=dict(frame[@"result"]), *record=dict(pending[rid]);
    NSString *op=str(record[@"method"]);
    if ([method isEqual:@"server"]) {
        caps=array(params[@"capabilities"]);
        if (![params[@"apron"] isEqual:@11]) { [self disconnect]; [self refresh:@"Requires Apron v11"]; return; }
        if (!authorized && !waitingAuth) {
            NSString *scheme=signingIn?@"external":credential.length?@"token":@"guest";
            externalAvailable=[array(params[@"auth"]) containsObject:@"external"] &&
                [endpoint(endpointString).scheme isEqual:@"wss"] && !credential.length && !signingIn;
            [self layout:nil];
            if (![array(params[@"auth"]) containsObject:scheme]) {
                [self disconnect]; [self refresh:@"Requested sign-in method is unavailable."]; return;
            }
            NSDictionary *auth;
            if (signingIn) auth=redemption ?: @{@"scheme":scheme};
            else if (browserAccount) auth=@{@"scheme":scheme,@"token":credential};
            else if (credential.length) auth=@{@"scheme":scheme,@"token":credential,@"name":handle.stringValue};
            else auth=@{@"scheme":scheme,@"name":username};
            waitingAuth=YES; [self request:@"auth" params:auth];
        }
        [self controls]; return;
    }
    if (rid.length && !record.count) return;
    if (rid.length) [pending removeObjectForKey:rid];
    BOOL sending=record[@"draft"]!=nil;
    if ([rid isEqual:pending[@"sending"]]) [pending removeObjectForKey:@"sending"];
    if (frame[@"error"]) {
        NSDictionary *error=dict(frame[@"error"]);
        if ([op isEqual:@"auth"]) {
            // Keep server text and credential material out of the UI.
            NSString *message=redemption?@"Server rejected sign-in · Start again":
                signingIn?@"Server refused browser sign-in":credential.length?@"Session rejected · Sign in again":@"Guest access denied";
            if ([error[@"name"] isEqual:@"rate_limited"]) message=@"Too many attempts · Wait before retrying";
            [self disconnect]; [self refresh:message]; return;
        }
        NSNumber *delay=dict(error[@"data"])[@"retry_after"];
        if ([delay isKindOfClass:NSNumber.class] && delay.doubleValue>0) {
            double wait=MIN(86400,delay.doubleValue);
            blockedUntil=NSDate.date.timeIntervalSince1970+wait;
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW,(int64_t)(wait*NSEC_PER_SEC)),dispatch_get_main_queue(),^{[self controls];});
        }
        if (sending) {
            retryId=nil;
            if ([error[@"name"] isEqual:@"denied"]) {
                [self refresh:@"Post denied · Draft kept"]; return;
            }
        }
        if ([op isEqual:@"history"]) { [recovering removeObjectForKey:str(record[@"room"])]; [buffered removeObjectForKey:str(record[@"room"])]; }
        [self refresh:[NSString stringWithFormat:@"%@ failed · %@%@",op,str(error[@"message"]),sending?@" · Draft kept":@""]];
        return;
    }
    if ([op isEqual:@"auth"]) {
        if (signingIn && !redemption) { [self startLogin:dict(result[@"external"])]; return; }
        NSDictionary *you=dict(result[@"you"]);
        NSString *uid=str(you[@"user_id"]);
        if (!uid.length || (signingIn && !str(result[@"token"]).length) ||
            (credential.length && identity.length && ![identity isEqual:uid])) {
            [self disconnect]; [self refresh:@"Authentication failed."]; return;
        }
        identity=uid;
        if (signingIn) {
            signingIn=NO; redemption=nil; browserAccount=YES; credential=result[@"token"];
            scope=hashKey([NSString stringWithFormat:@"account\n%@\n%@",endpointString,identity]);
            [self loadDrafts];
            if (!linkedRoom && ([self guestDraft].length || composer.stringValue.length)) inbox=NO;
        }
        [self updateAccount:you];
        authorized=YES; waitingAuth=NO; attempts=0;
        state=core(@{@"user":identity,@"resolved":resolved});
        [self connectedStatus];
        if ([caps containsObject:@"rooms"]) [self request:@"room_list" params:@{@"members":@YES}];
        awaitingRooms=[caps containsObject:@"rooms"] && [caps containsObject:@"history"];
        if (!awaitingRooms && [caps containsObject:@"history"]) [self request:@"history" params:@{@"limit":@200}];
        [window makeFirstResponder:inbox?table:composer];
    }
    if (!authorized) return;
    if ([method isEqual:@"user"] && [dict(params[@"you"])[@"user_id"] isEqual:identity]) {
        [self updateAccount:params[@"you"]]; [self connectedStatus];
    }
    if ([op isEqual:@"room_list"] && awaitingRooms) {
        awaitingRooms=NO;
        for (id value in array(result[@"joined"])) {
            NSDictionary *r=dict(value);
            NSString *rid=str(r[@"room_id"]), *head=str(r[@"latest_log_id"]), *floor=str(r[@"history_log_id"]);
            if (!rid.length || !head.length) continue;
            NSString *cursor=checkpoints[rid];
            if (cursor && [floor compare:successor(cursor) ?: @"" options:NSNumericSearch]==NSOrderedDescending) {
                state=core(@{@"drop":rid}); [checkpoints removeObjectForKey:rid]; cursor=nil;
            }
            NSDictionary *query=cursor?bounds(rid,cursor,head):@{@"room_id":rid,@"before":head,@"limit":@200};
            if (!query) continue;
            recovering[rid]=head;
            [self request:@"history" params:query];
        }
        for (NSString *rid in buffered.allKeys) if (!recovering[rid]) [self flush:rid since:checkpoints[rid]];
    }
    NSString *liveRoom=str(params[@"room_id"]);
    if ((awaitingRooms || recovering[liveRoom]) && liveRoom.length && ([method isEqual:@"message"] || [method isEqual:@"reactions"])) {
        if (!buffered[liveRoom]) buffered[liveRoom]=[NSMutableArray new];
        if ([buffered[liveRoom] count]>=2000) { [self retry]; return; }
        [buffered[liveRoom] addObject:frame]; return;
    }
    if ([op isEqual:@"room_list"] || [method isEqual:@"room_update"]) {
        NSDictionary *info=method.length?params:result;
        if ([op isEqual:@"room_list"]) [roomTitles removeAllObjects];
        for (NSString *group in @[@"joined",@"not_joined",@"updated",@"rooms"]) {
            for (id item in array(info[group])) {
                NSDictionary *r=dict(item);
                NSString *rid=str(r[@"room_id"]);
                if (rid.length && r[@"title"]) roomTitles[rid]=str(r[@"title"]);
            }
        }
        NSMutableOrderedSet *notJoined=[NSMutableOrderedSet orderedSetWithArray:[op isEqual:@"room_list"]?@[]:available];
        for (id r in array(info[@"not_joined"])) if (str(dict(r)[@"room_id"]).length) [notJoined addObject:dict(r)[@"room_id"]];
        for (id r in array(info[@"joined"])) [notJoined removeObject:str(dict(r)[@"room_id"])];
        available=notJoined.array;
        if (linkedRoom && [op isEqual:@"room_list"]) {
            BOOL found=[available containsObject:linkedRoom];
            for (NSDictionary *item in array(info[@"joined"])) if ([str(dict(item)[@"room_id"]) isEqual:linkedRoom]) found=YES;
            if (found) {
                [self remember]; inbox=NO; room=linkedRoom; [self restore];
                if ([available containsObject:room]) [self refresh:@"Choose Join to enter"];
            } else [self refresh:@"Room link unavailable"];
            linkedRoom=nil;
        }
        if ([op isEqual:@"room_list"] && !inbox && ![available containsObject:room] && array(info[@"joined"]).count &&
            ![array(info[@"joined"]) filteredArrayUsingPredicate:[NSPredicate predicateWithBlock:^BOOL(id obj, NSDictionary *bindings){
                return [str(dict(obj)[@"room_id"]) isEqual:self->room];
            }]].count) {
            [self remember]; room=str(dict(array(info[@"joined"]).firstObject)[@"room_id"]); [self restore];
        }
    }
    if ([op isEqual:@"room_join"] || [op isEqual:@"room_leave"]) {
        [self request:@"room_list" params:@{@"members":@YES}];
        if ([op isEqual:@"room_join"] && [caps containsObject:@"history"])
            [self request:@"history" params:@{@"room_id":record[@"room"],@"limit":@200}];
    }
    if (sending && str(result[@"message_id"]).length) {
        retryId=nil; retryPayload=nil;
        // Guest IDs rotate. Keep only acknowledged message IDs out of this
        // profile's inbox, without granting edit rights to a past identity.
        if (apron_triage() && ![resolved containsObject:result[@"message_id"]]) {
            [resolved addObject:result[@"message_id"]];
            state=core(@{@"resolved":resolved});
        }
        if ([drafts[record[@"draft"]] isEqual:record[@"text"]]) [drafts removeObjectForKey:record[@"draft"]];
        if ([record[@"draft"] isEqual:activeDraft] && [composer.stringValue isEqual:record[@"text"]]) {
            composer.stringValue=@""; [self cancel];
            if (!inbox) [window makeFirstResponder:composer];
        }
        [self save]; [self refresh:@"Delivered"];
    }
    if (method.length && ![@[@"room_update",@"message",@"reactions",@"user"] containsObject:method]) return;
    state=core(@{@"frame":frame});
    NSString *ridRoom=str(record[@"room"]);
    if ([op isEqual:@"history"] && recovering[ridRoom]) {
        NSString *head=recovering[ridRoom];
        if ([result[@"more"] isEqual:@YES] && checkpoints[ridRoom]) {
            NSString *cursor=str(result[@"last_log_id"]);
            NSDictionary *next=bounds(ridRoom,cursor,head);
            if (!next || !cursor.length || [cursor compare:record[@"after"] options:NSNumericSearch]==NSOrderedAscending) {
                [self refresh:@"Invalid history cursor · reconnect to retry"]; return;
            }
            [self request:@"history" params:next]; return;
        }
        [self flush:ridRoom since:head]; checkpoints[ridRoom]=head;
        [recovering removeObjectForKey:ridRoom];
    }
    [self draw];
}
- (void)flush:(NSString *)rid since:(NSString *)head {
    for (NSDictionary *wire in buffered[rid]) {
        NSString *log=str(dict(wire[@"params"])[@"log_id"]);
        if (!head.length || [log compare:head options:NSNumericSearch]==NSOrderedDescending) state=core(@{@"frame":wire});
    }
    [buffered removeObjectForKey:rid];
}
- (void)receive {
    NSURLSessionWebSocketTask *current=socket;
    [current receiveMessageWithCompletionHandler:^(NSURLSessionWebSocketMessage *message,NSError *err){
        dispatch_async(dispatch_get_main_queue(), ^{
            if (current!=self->socket) return;
            if (err) { [self retry]; return; }
            NSDictionary *frame=decode([message.string dataUsingEncoding:NSUTF8StringEncoding]);
            if (!frame.count) [self refresh:@"Invalid server frame · draft kept"];
            else [self consume:frame];
            if (current==self->socket) [self receive];
        });
    }];
}
- (void)openSocket {
    generation++; waitingAuth=NO; authorized=NO; connected=YES; [pending removeAllObjects]; [recovering removeAllObjects]; [buffered removeAllObjects]; awaitingRooms=NO;
    [self refresh:@"Connecting…"];
    NSURLSessionConfiguration *cfg=NSURLSessionConfiguration.ephemeralSessionConfiguration;
    cfg.HTTPShouldSetCookies=NO; cfg.URLCache=nil; cfg.URLCredentialStorage=nil;
    session=[NSURLSession sessionWithConfiguration:cfg delegate:self delegateQueue:nil];
    socket=[session webSocketTaskWithURL:[NSURL URLWithString:endpointString]];
    socket.maximumMessageSize=4*1024*1024;
    [socket resume]; [self receive];
    ping=[NSTimer scheduledTimerWithTimeInterval:20 repeats:YES block:^(NSTimer *t){
        NSURLSessionWebSocketTask *current=self->socket;
        [current sendPingWithPongReceiveHandler:^(NSError *err){
            if(err) dispatch_async(dispatch_get_main_queue(),^{if(current==self->socket) [self retry];});
        }];
    }];
}
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task willPerformHTTPRedirection:(NSHTTPURLResponse *)response newRequest:(NSURLRequest *)request completionHandler:(void (^)(NSURLRequest *))completionHandler {
    completionHandler(nil);
}
- (void)closeSocket {
    generation++; authorized=NO; waitingAuth=NO;
    [ping invalidate]; ping=nil;
    [socket cancelWithCloseCode:NSURLSessionWebSocketCloseCodeNormalClosure reason:nil]; socket=nil;
    [session invalidateAndCancel]; session=nil;
}
- (void)retry {
    if (signingIn) { [self disconnect]; [self refresh:@"Sign-in interrupted · Try again"]; return; }
    [self closeSocket];
    if (!connected) return;
    NSInteger seq=generation;
    int delay=1<<MIN(5,attempts); attempts++;
    [self refresh:[NSString stringWithFormat:@"Connection lost   ·   Retrying in %ds   ·   Draft kept",delay]];
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW,delay*NSEC_PER_SEC),dispatch_get_main_queue(),^{
        if (self->generation==seq && self->connected) [self openSocket];
    });
}
- (void)disconnect {
    [self remember]; [self closeSocket]; connected=NO; // Preserve preview privacy across reconnects.
    login=nil; [browser cancel]; browser=nil; [localReturn stop]; localReturn=nil;
    credential=nil; token.stringValue=@""; [self clear]; [self draw]; [self refresh:@"Disconnected"];
}
- (void)forget:(id)sender {
    NSString *key=scope ?: [self profile];
    [self disconnect];
    NSUserDefaults *prefs=NSUserDefaults.standardUserDefaults;
    if (key.length) [prefs removeObjectForKey:key];
    [prefs removeObjectForKey:@"server"]; [prefs removeObjectForKey:@"name"];
    handle.stringValue=@""; address.stringValue=@""; [self refresh:@"Server and local drafts removed"];
}
- (NSString *)profile {
    NSString *url=endpoint(address.stringValue).absoluteString;
    if (!url) return nil;
    return hashKey([NSString stringWithFormat:@"%@\n%@\n%@",url,handle.stringValue,hashKey(token.stringValue)]);
}
- (void)toggle:(id)sender {
    if (connected) { [self disconnect]; return; }
    NSDictionary *link=roomLink([address.stringValue stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet]);
    if (link && token.stringValue.length) { [self refresh:@"Clear token before using a room link"]; return; }
    NSURL *url=endpoint(link[@"server"] ?: address.stringValue);
    username=[handle.stringValue stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    if (!url || !username.length) { [self refresh:@"Use wss:// or loopback ws:// and a display name."]; return; }
    if (token.stringValue.length && ![url.scheme isEqual:@"wss"]) { [self refresh:@"Use a secure WSS address for token sign-in."]; return; }
    address.stringValue=url.absoluteString; handle.stringValue=username;
    [self clear]; linkedRoom=link[@"room"]; endpointString=url.absoluteString; credential=token.stringValue; scope=[self profile];
    NSUserDefaults *prefs=NSUserDefaults.standardUserDefaults;
    [prefs setObject:endpointString forKey:@"server"]; [prefs setObject:username forKey:@"name"];
    [self loadDrafts]; [self openSocket];
}
@end

@implementation ApronWindow
- (void)sendEvent:(NSEvent *)e {
    if (e.type==NSEventTypeKeyDown && !(e.modifierFlags & (NSEventModifierFlagCommand|NSEventModifierFlagControl|NSEventModifierFlagOption))
        && [(Client *)NSApp.delegate shortcut:e.charactersIgnoringModifiers.lowercaseString]) return;
    [super sendEvent:e];
}
@end

static void menu(void) {
    NSMenu *bar=[NSMenu new];
    NSMenuItem *app=[bar addItemWithTitle:@"" action:nil keyEquivalent:@""];
    NSMenu *main=[NSMenu new]; [app setSubmenu:main];
    [main addItemWithTitle:@"Quit" action:@selector(terminate:) keyEquivalent:@"q"];
    NSMenuItem *editing=[bar addItemWithTitle:@"Edit" action:nil keyEquivalent:@""];
    NSMenu *edit=[NSMenu new]; editing.submenu=edit;
    [edit addItemWithTitle:@"Undo" action:@selector(undo:) keyEquivalent:@"z"];
    [edit addItemWithTitle:@"Cut" action:@selector(cut:) keyEquivalent:@"x"];
    [edit addItemWithTitle:@"Copy" action:@selector(copy:) keyEquivalent:@"c"];
    [edit addItemWithTitle:@"Paste" action:@selector(paste:) keyEquivalent:@"v"];
    [edit addItemWithTitle:@"Select All" action:@selector(selectAll:) keyEquivalent:@"a"];
    NSMenu *navigation=[NSMenu new];
    [bar addItemWithTitle:@"Navigate" action:nil keyEquivalent:@""].submenu=navigation;
    [navigation addItemWithTitle:@"Choose Room" action:@selector(chooseRoom:) keyEquivalent:@"k"];
    [navigation addItemWithTitle:@"Search Messages" action:@selector(findText:) keyEquivalent:@"f"];
    [navigation addItemWithTitle:@"Previous Room" action:@selector(stepRoom:) keyEquivalent:@"["].tag=-1;
    [navigation addItemWithTitle:@"Next Room" action:@selector(stepRoom:) keyEquivalent:@"]"].tag=1;
    [navigation addItemWithTitle:@"Write Message" action:@selector(focusComposer:) keyEquivalent:@"l"];
    [navigation addItemWithTitle:@"Keyboard Shortcuts" action:@selector(help:) keyEquivalent:@"/"];
    NSApp.mainMenu=bar;
}
int apron_main(int argc,const char **argv) {
    @autoreleasepool {
        if (argc==2 && !strcmp(argv[1],"--replay")) {
            char *line=NULL; size_t size=0;
            while(getline(&line,&size,stdin)>0) @autoreleasepool {
                NSDictionary *input=decode([NSData dataWithBytes:line length:strlen(line)]);
                if (input[@"endpoint"] || input[@"bounds"]) {
                    NSDictionary *b=dict(input[@"bounds"]);
                    NSDictionary *out=input[@"endpoint"]?@{@"url":endpoint(str(input[@"endpoint"])).absoluteString ?: @""}:
                        bounds(str(b[@"room"]),str(b[@"cursor"]),str(b[@"head"]))?:@{};
                    puts([[[NSString alloc] initWithData:json(out) encoding:NSUTF8StringEncoding] UTF8String]); fflush(stdout); continue;
                }
                char *reply=apron_event(line);
                puts(reply ?: "{}"); fflush(stdout); apron_free(reply);
            }
            free(line); return 0;
        }
        NSApplication *app=NSApplication.sharedApplication;
        [app setActivationPolicy:NSApplicationActivationPolicyRegular];
        Client *controller=[Client new]; app.delegate=controller; menu(); [app run];
    }
    return 0;
}
