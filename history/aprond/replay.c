// Headless replay host for the generated core, for systems without AppKit.
// It speaks the same line protocol as `Relay --replay` in clients/support/window.m:
// one JSON event per input line, one JSON reply per output line.
#define _POSIX_C_SOURCE 200809L
#include <stdio.h>
#include <stdlib.h>

extern char *apron_event(const char *);
extern void apron_free(char *);
extern int apron_triage(void);

int main(void) {
    if (apron_triage() != 1) return 2;
    char *line = NULL;
    size_t capacity = 0;
    while (getline(&line, &capacity, stdin) > 0) {
        char *reply = apron_event(line);
        puts(reply ? reply : "{}");
        fflush(stdout);
        if (reply) apron_free(reply);
    }
    free(line);
    return ferror(stdin) ? 3 : 0;
}
