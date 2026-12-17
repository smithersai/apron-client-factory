#pragma once
// Native host shared by the two independently compiled client cores.
// All UI, transport and persistence callbacks cross the main queue.
#import <Cocoa/Cocoa.h>
#import <Security/Security.h>
#import <AuthenticationServices/AuthenticationServices.h>
#import <CommonCrypto/CommonDigest.h>
#import <mach-o/dyld.h>
extern char *apron_event(const char *);
extern void apron_free(char *);
extern int apron_triage(void);
static inline NSString *str(id x) { return [x isKindOfClass:NSString.class] ? x : @""; }
static inline NSArray *array(id x) { return [x isKindOfClass:NSArray.class] ? x : @[]; }
static inline NSDictionary *dict(id x) { return [x isKindOfClass:NSDictionary.class] ? x : @{}; }
static inline NSData *json(id x) { return [NSJSONSerialization dataWithJSONObject:x options:0 error:nil]; }
static inline NSDictionary *decode(NSData *d) {
    return d.length ? dict([NSJSONSerialization JSONObjectWithData:d options:0 error:nil]) : @{};
}
@interface ApronWindow : NSWindow
@end
@class BrowserLogin, LocalReturn;
@interface Client : NSObject <NSApplicationDelegate,NSTableViewDataSource,NSTableViewDelegate,NSSearchFieldDelegate,NSURLSessionTaskDelegate,ASWebAuthenticationPresentationContextProviding> {
    NSWindow *window;
    NSButton *signIn, *safari, *restoreGuest;
    LocalReturn *localReturn;
    BOOL useSafari;
    ASWebAuthenticationSession *browser;
    BrowserLogin *login;
    NSDictionary *redemption;
    NSString *guestScope;
    BOOL signingIn, browserAccount, externalAvailable, readOnly;
    NSButton *privacy,*keyboard,*undoResolve,*focusFilter,*draftSuggestion;
    NSDictionary *workflow,*returnPoint;
    NSButton *jump;
    NSString *highlight;
    NSSearchField *search;
    NSTextField *brand,*profileName,*section,*alternate,*heading,*emptyTitle,*emptyHint;
    NSImageView *emptyIcon;
    NSString *lastResolved,*linkedRoom;
    NSMutableDictionary *checkpoints, *recovering, *buffered;
    BOOL awaitingRooms;
    NSView *sidebar;
    NSStackView *roomButtons;
    NSTextField *address, *handle, *status, *composer, *context, *people;
    NSSecureTextField *token;
    NSButton *connect, *send, *reply, *edit, *remove, *react, *resolve, *membership, *forget;
    NSPopUpButton *picker;
    NSTableView *table;
    NSScrollView *scroller;
    NSURLSessionWebSocketTask *socket;
    NSURLSession *session;
    NSTimer *ping;
    NSMutableDictionary *pending, *drafts, *roomTitles;
    NSMutableArray *resolved;
    NSMutableOrderedSet *knownRooms;
    NSArray *rows, *caps, *available;
    NSDictionary *state;
    NSString *identity, *room, *scope, *target, *mode, *endpointString, *username, *credential, *activeDraft;
    BOOL connected, authorized, waitingAuth, inbox, rendering;
    NSInteger attempts, generation;
    double blockedUntil;
    NSString *retryId;
    NSDictionary *retryPayload;
    NSDate *lastRetry;
}

- (Class)windowClass;
- (void)buildWindow;
- (void)layout:(id)sender;
- (void)controls;
- (void)disconnect;
- (void)openSocket;
- (void)closeSocket;
- (void)signIn:(id)sender;
- (void)restoreGuest:(id)sender;
- (void)launchSafari:(NSURL *)url completion:(void (^)(NSError *))completion;
- (BOOL)presentLogin:(NSURL *)url completion:(ASWebAuthenticationSessionCompletionHandler)completion;
- (void)toggle:(id)sender;
- (void)consume:(NSDictionary *)frame;
- (void)switchRoom:(id)sender;
- (void)send:(id)sender;
- (void)edit:(id)sender;
- (void)react:(id)sender;
- (void)forget:(id)sender;
- (NSDictionary *)selected;
- (BOOL)shortcut:(NSString *)key;
@end
