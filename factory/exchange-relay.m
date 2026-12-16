// Parameterized loopback interop test for two Relay clients that BOTH export apron_triage() == 1.
// Links against the exact release window.o + generated Swift or Rust core object.
// Usage: exchange-relay <sender|replier> <ws://127.0.0.1:PORT/ws> <DisplayName>
#import "../clients/support/window.h"

static BOOL waitFor(BOOL (^ready)(void)) {
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:12];
    while (!ready() && deadline.timeIntervalSinceNow > 0) {
        [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:.025]];
    }
    return ready();
}

@interface RelayExchange : Client
@end

@implementation RelayExchange
- (BOOL)key:(NSString *)s code:(unsigned short)code {
    NSEvent *event = [NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint modifierFlags:0
        timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:window.windowNumber context:nil
        characters:s charactersIgnoringModifiers:s isARepeat:NO keyCode:code];
    [window sendEvent:event];
    return YES;
}

- (int)runRole:(NSString *)role url:(NSString *)url displayName:(NSString *)displayName {
    if (apron_triage() != 1) {
        fprintf(stderr, "Expected apron_triage() == 1 in both Swift and Rust Relay builds\n");
        return 2;
    }
    BOOL isReplier = [role isEqual:@"replier"];
    [self buildWindow];
    handle.stringValue = displayName;
    address.stringValue = url;
    [connect sendAction:connect.action to:connect.target];
    if (!waitFor(^BOOL { return self->authorized && !self->awaitingRooms && !self->recovering.count; })) {
        fprintf(stderr, "Connection failed: %s\n", status.stringValue.UTF8String);
        return 3;
    }
    if (!isReplier) {
        // Switch from Unread inbox into the #general room to originate the thread.
        if (inbox && picker.numberOfItems > 1) {
            [picker selectItemAtIndex:1];
            [self switchRoom:picker];
        }
    }
    puts("ready");
    fflush(stdout);

    if (isReplier) {
        if (!waitFor(^BOOL { return self->rows.count == 1; })) return 4;
        if (![str(dict(rows[0][@"body"])[@"text"]) isEqual:@"Is this thread live?"]) return 5;
        [window makeFirstResponder:table];
        [self key:@"r" code:15];
        if (![mode isEqual:@"Reply"] || ![target isEqual:rows[0][@"message_id"]]) return 6;
    }

    NSString *text = isReplier ? @"Yes, reading you in Relay." : @"Is this thread live?";
    if (![window makeFirstResponder:composer]) return 7;
    [(NSTextView *)composer.currentEditor insertText:text replacementRange:NSMakeRange(NSNotFound, 0)];
    [self key:@"\r" code:36];
    if (!waitFor(^BOOL { return !self->composer.stringValue.length && !self->pending[@"sending"]; })) return 8;

    if (isReplier) {
        [window makeFirstResponder:table];
        [self key:@"d" code:2];
        if (rows.count) return 9;
        [self key:@"u" code:32];
        if (rows.count != 1) return 10;
    } else {
        if (!waitFor(^BOOL { return self->rows.count == 2; })) return 11;
        if (![str(dict(rows[1][@"body"])[@"text"]) isEqual:@"Yes, reading you in Relay."] ||
            ![dict(rows[1][@"reply_to"])[@"message_id"] isEqual:rows[0][@"message_id"]]) return 12;
    }

    NSDictionary *evidence = @{
        @"role": role,
        @"triage": @(apron_triage()),
        @"user": identity,
        @"messages": [rows valueForKey:@"message_id"],
        @"sent": text,
    };
    puts([[[NSString alloc] initWithData:json(evidence) encoding:NSUTF8StringEncoding] UTF8String]);
    [self forget:nil];
    return 0;
}
@end

int main(int argc, const char **argv) {
    @autoreleasepool {
        if (argc != 4) {
            fprintf(stderr, "Usage: %s <sender|replier> <ws-url> <display-name>\n", argv[0]);
            return 1;
        }
        [NSApplication sharedApplication];
        RelayExchange *app = [RelayExchange new];
        NSApp.delegate = app;
        return [app runRole:[NSString stringWithUTF8String:argv[1]]
                        url:[NSString stringWithUTF8String:argv[2]]
                displayName:[NSString stringWithUTF8String:argv[3]]];
    }
}
