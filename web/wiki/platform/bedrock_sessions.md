# Bedrock Sessions & Interface Discovery

Before you can capture a single frame, apply a BPF filter, or inject raw bytes onto the wire, you need two things: knowing **which network interfaces exist** on the host, and holding an **open `bedrock_session_t *` handle** configured for your capture source.

This page documents Bedrock's session lifecycle and interface discovery modules in detail, covering:

- `src/session/config.c` (`bedrock_config_default()`)
- `src/session/open_live.c` (`bedrock_open()`)
- `src/session/open_file.c` (`bedrock_open_file()`)
- `src/session/info.c` (`bedrock_session_iface()`, `bedrock_session_datalink_name()`, `bedrock_session_filter()`)
- `src/session/close.c` (`bedrock_close()`)
- `src/interfaces/list.c` (`bedrock_list_interfaces()`)
- `src/interfaces/free.c` (`bedrock_free_interfaces()`)
- `src/interfaces/format_addr.c` (`bedrock_format_sockaddr()`)

---

## Session Architecture: One Opaque Handle for Live & Offline Sources

In `bedrock.h`, `bedrock_session_t` is an opaque forward-declared typedef (`typedef struct bedrock_session bedrock_session_t`). Keeping the struct definition inside `src/internal/bedrock_internal.h` means your application never depends on `<pcap/pcap.h>` and cannot accidentally corrupt `libpcap` state.

Internally, `struct bedrock_session` contains five fields:

| Field | Type | Purpose |
| :--- | :--- | :--- |
| `handle` | `pcap_t *` | Underlying `libpcap` live or offline capture handle. |
| `iface_name` | `char *` | Heap-owned interface name (for live sessions) or `.pcap` file path (for offline sessions). |
| `active_filter` | `char *` | Heap-owned copy of the currently installed BPF expression, or `NULL` if no filter is active. |
| `datalink` | `int` | Cached `pcap_datalink(handle)` integer (e.g., `DLT_EN10MB`, `DLT_IEEE802_11_RADIO`). |
| `is_offline` | `int` | `1` when opened via `bedrock_open_file()`, `0` when opened via `bedrock_open()`. |

Because both `bedrock_open()` and `bedrock_open_file()` produce the exact same `bedrock_session_t *`, downstream functions (`bedrock_set_filter()`, `bedrock_capture()`, `bedrock_next()`, `bedrock_stop()`, `bedrock_writer_open()`, and `bedrock_close()`) work identically regardless of whether packets come from a live NIC or a `.pcap` file on disk. The only operations that distinguish them are `bedrock_send()` (which rejects offline sessions with `BEDROCK_ERR_INVALID_ARG`) and `bedrock_set_filter()` (which skips `pcap_lookupnet()` on offline sessions).

---

## Live Capture Configuration (`config.c`)

When opening a live interface with `bedrock_open()`, you can pass `NULL` for the `config` parameter to use sensible defaults, or pass a pointer to a `bedrock_config_t` initialized from `bedrock_config_default()`:

```c
typedef struct bedrock_config {
    int snaplen;     /* Max bytes captured per packet (default: 65535) */
    int promiscuous; /* Non-zero to enable promiscuous mode (default: 1) */
    int timeout_ms;  /* Read timeout in milliseconds (default: 1000) */
} bedrock_config_t;
```

### Default Values & Tuning Guidelines

| Field | Macro in `bedrock_internal.h` | Default | Valid Range | Operational Impact |
| :--- | :--- | :---: | :--- | :--- |
| `snaplen` | `BEDROCK_DEFAULT_SNAPLEN` | `65535` | `> 0` | Maximum bytes captured per packet. `65535` captures full standard Ethernet, jumbo, and 802.11+Radiotap frames without truncation. |
| `promiscuous` | `BEDROCK_DEFAULT_PROMISCUOUS` | `1` | Any `int` (`!= 0` enables) | Captures all traffic visible on the link, not just frames addressed to the host MAC. Set to `0` on shared links if you only want host-unicast/broadcast/multicast traffic. |
| `timeout_ms` | `BEDROCK_DEFAULT_TIMEOUT_MS` | `1000` | `>= 0` | Kernel read-buffer timeout in milliseconds. Controls how long `pcap_next_ex()` / `pcap_loop()` batches packets before waking up. |

> **Tip:** Always start from `bedrock_config_t cfg = bedrock_config_default();` and override only the fields you want to change. If you zero-initialize `bedrock_config_t cfg = {0};` without calling `bedrock_config_default()`, `cfg.snaplen` will be `0`, causing `bedrock_open()` to reject it with `BEDROCK_ERR_INVALID_ARG` (`"snaplen must be positive"`).

### Choosing `timeout_ms`

- **`timeout_ms = 1000` (Default):** Good balance between low CPU wakeups and responsive shutdown when `bedrock_stop()` is called.
- **`timeout_ms = 100` to `250`:** Ideal for interactive UIs or `bedrock_next()` polling loops where you want fast `BEDROCK_TIMEOUT` wakeups to check a stop flag or update a progress indicator.
- **`timeout_ms = 0`:** On Linux `libpcap`, a timeout of `0` may wait indefinitely until the kernel ring buffer fills up. Avoid `0` unless you are doing high-throughput batch capture and explicitly interrupt with `bedrock_stop()`.

---

## Opening a Live Capture Session (`open_live.c`)

```c
bedrock_status_t bedrock_open(const char *iface_name,
                              const bedrock_config_t *config,
                              bedrock_session_t **out_session,
                              char *errbuf,
                              size_t errbuf_size);
```

### Why Bedrock Uses the Two-Step `pcap_create()` + `pcap_activate()` API

Legacy `libpcap` tutorials often use `pcap_open_live()`, which combines handle creation, option configuration, and activation into a single opaque call. Bedrock deliberately uses `libpcap`'s modern two-step API (`pcap_create()` followed by `pcap_set_snaplen()`, `pcap_set_promisc()`, `pcap_set_timeout()`, and `pcap_activate()`):

1. **Pre-Activation Configuration:** Options like `snaplen`, `promiscuous`, and `timeout_ms` must be set before `pcap_activate()` allocates kernel ring buffers.
2. **Structured Error Classification:** `pcap_activate()` returns specific negative status codes (`PCAP_ERROR_NO_SUCH_DEVICE`, `PCAP_ERROR_PERM_DENIED`, etc.) instead of a generic `-1`, allowing `open_live.c` to translate them into actionable `bedrock_status_t` codes.
3. **Graceful Warnings:** Positive return codes from `pcap_activate()` (such as `PCAP_WARNING_PROMISC_NOTSUP`) are non-fatal warnings. `bedrock_open()` treats `rc >= 0` as success and only fails when `rc < 0`.

### Step-by-Step Execution Flow in `open_live.c`

1. **Clear Output Early:** If `out_session == NULL`, return `BEDROCK_ERR_INVALID_ARG`. Otherwise immediately set `*out_session = NULL` so callers never inspect a stale pointer if an error occurs later.
2. **Validate Arguments:** Reject `NULL` or empty `iface_name` (`iface_name[0] == '\0'`), `cfg.snaplen <= 0`, and `cfg.timeout_ms < 0` with `BEDROCK_ERR_INVALID_ARG`.
3. **Allocate & Copy Name:** Allocate `struct bedrock_session` with `calloc(1, sizeof(*session))` and duplicate `iface_name` with `bedrock_dup_string()`. The caller can safely free or overwrite `iface_name` immediately after `bedrock_open()` returns.
4. **Create & Configure `pcap_t`:** Call `pcap_create(iface_name, pcap_errbuf)`, then apply `pcap_set_snaplen()`, `pcap_set_promisc(handle, cfg.promiscuous != 0)`, and `pcap_set_timeout()`. Any failure frees `session->iface_name` and `session`, closes `handle`, and returns `BEDROCK_ERR_PCAP`.
5. **Activate & Map Errors:** Call `pcap_activate(handle)`. If `rc < 0`, `bedrock_write_err()` records `pcap_statustostr(rc)`, resources are freed, and `map_activate_error(rc)` returns:
   - `PCAP_ERROR_NO_SUCH_DEVICE` -> `BEDROCK_ERR_NOT_FOUND`
   - `PCAP_ERROR_PERM_DENIED` -> `BEDROCK_ERR_PERMISSION`
   - Any other negative code -> `BEDROCK_ERR_PCAP`
6. **Cache Datalink:** Store `session->datalink = pcap_datalink(handle)` and publish `*out_session = session`.

> **Note:** On Linux, `bedrock_open("mon0", ...)` opens the interface in whatever link mode it is currently configured for. Bedrock does **not** call `pcap_set_rfmon()`, because monitor mode on Linux is typically managed externally via `iw` (`iw dev wlan0 interface add mon0 type monitor`) or `airmon-ng` so the interface stays in monitor mode reliably across sessions.

---

## Opening an Offline `.pcap` File (`open_file.c`)

```c
bedrock_status_t bedrock_open_file(const char *path,
                                   bedrock_session_t **out_session,
                                   char *errbuf,
                                   size_t errbuf_size);
```

`bedrock_open_file()` wraps `pcap_open_offline(path, pcap_errbuf)` inside the same `bedrock_session_t` abstraction.

### Internal Behavior & `errno` Classification

1. Like `bedrock_open()`, `bedrock_open_file()` clears `*out_session = NULL` first and validates that `path` is non-NULL and non-empty.
2. It allocates `struct bedrock_session` and copies `path` into `session->iface_name`. That means calling `bedrock_session_iface(session)` on an offline session returns the `.pcap` file path.
3. Before calling `pcap_open_offline()`, it resets `errno = 0`. If `pcap_open_offline()` returns `NULL`, `open_file.c` inspects the saved `errno`:
   - `ENOENT` -> `BEDROCK_ERR_NOT_FOUND` (file does not exist)
   - `EACCES` or `EPERM` -> `BEDROCK_ERR_PERMISSION` (filesystem permissions deny read)
   - Anything else (for example, a corrupt or truncated PCAP header) -> `BEDROCK_ERR_PCAP`
4. On success, it caches `session->datalink = pcap_datalink(handle)` from the `.pcap` global file header and sets `session->is_offline = 1`.

> **Note:** `bedrock_open_file()` reads standard libpcap `.pcap` files (and `.pcapng` files if your system `libpcap` supports them via `pcap_open_offline()`). It does not require `CAP_NET_RAW` or root privileges.

---

## Inspecting Session Metadata (`info.c`)

Because `bedrock_session_t` is opaque, `src/session/info.c` provides three read-only, NULL-safe accessors:

| Function | Return Value on Valid Session | Return Value on `NULL` | Ownership |
| :--- | :--- | :--- | :--- |
| `bedrock_session_iface(session)` | Interface name (`"mon0"`) or file path (`"/tmp/cap.pcap"`). | `NULL` | Borrowed from `session`; valid until `bedrock_close()`. |
| `bedrock_session_datalink_name(session)` | Static `libpcap` DLT name (`"EN10MB"`, `"IEEE802_11_RADIO"`, `"LINUX_SLL"`), or `"unknown"` if `pcap_datalink_val_to_name()` returns `NULL`. | `NULL` | Static `libpcap` string; never free. |
| `bedrock_session_filter(session)` | Currently active BPF expression string, or `NULL` if no filter is set (or cleared with `""`). | `NULL` | Borrowed from `session`; invalidated if `bedrock_set_filter()` or `bedrock_close()` is called. |

> **Warning:** Do not cache the pointer returned by `bedrock_session_filter(session)` across calls to `bedrock_set_filter()`. When a new filter is installed, `bedrock_set_filter()` calls `free(session->active_filter)` and replaces it with the new string.

---

## Closing a Session (`close.c`)

```c
void bedrock_close(bedrock_session_t *session);
```

`bedrock_close()` releases all resources owned by `session` in order:

1. If `session == NULL`, it returns immediately (safe no-op).
2. If `session->handle != NULL`, it calls `pcap_close(session->handle)`.
3. It frees `session->active_filter`, `session->iface_name`, and finally `session` itself.

> **Important:** Make sure no background thread is still inside `bedrock_capture()` or `bedrock_next()` when you call `bedrock_close()`. Call `bedrock_stop(session)` first, join the worker thread, and only then call `bedrock_close(session)`. Also close any `bedrock_writer_t *` opened from the session before or right after stopping, since `bedrock_writer_t` wraps its own `pcap_dumper_t *`.

---

## Interface Discovery (`interfaces/list.c`, `free.c`, `format_addr.c`)

Before opening a live session, applications often need to show available interfaces, check whether an interface is `UP` and `RUNNING`, or inspect its assigned IPv4/IPv6 addresses.

```c
typedef struct bedrock_iface {
    char *name;            /* System interface name, e.g. "lo", "wlan0" */
    char *description;     /* Optional human-readable description, or NULL */
    char **addresses;      /* Array of formatted IPv4/IPv6 address strings */
    size_t address_count;  /* Number of entries in `addresses` */
    int is_loopback;       /* Non-zero if loopback interface */
    int is_up;             /* Non-zero if interface is administratively up */
    int is_running;        /* Non-zero if interface is running / connected */
} bedrock_iface_t;

typedef struct bedrock_iface_list {
    bedrock_iface_t *items;
    size_t count;
} bedrock_iface_list_t;

bedrock_status_t bedrock_list_interfaces(bedrock_iface_list_t *out_list,
                                         char *errbuf,
                                         size_t errbuf_size);

void bedrock_free_interfaces(bedrock_iface_list_t *list);
```

### How `list.c` Builds an Owned Snapshot

`libpcap`'s `pcap_findalldevs()` returns a linked list of `pcap_if_t` nodes backed by internal `libpcap` allocations that must be freed with `pcap_freealldevs()`. Rather than exposing `pcap_if_t` or forcing callers to hold `libpcap` memory open, `bedrock_list_interfaces()` copies everything into a flat, caller-owned array:

1. **Initialize Output First:** `out_list->items = NULL; out_list->count = 0;` so even on failure, calling `bedrock_free_interfaces(out_list)` is safe.
2. **Query `libpcap`:** Calls `pcap_findalldevs(&alldevs, pcap_errbuf)`. If it returns `-1`, returns `BEDROCK_ERR_PCAP`.
3. **Count & Allocate Contiguous Array:** Counts the nodes in `alldevs` and allocates `calloc(count, sizeof(bedrock_iface_t))`. Using `calloc` guarantees all pointers start as `NULL`, so partial-allocation rollback via `bedrock_free_interfaces()` never frees uninitialized pointers.
4. **Copy Metadata & Bitmask Flags:** Duplicates `d->name` and optional `d->description` (frequently `NULL` on Linux), and converts `d->flags` bitmasks into `0`/`1` integers:
   - `is_loopback = (d->flags & PCAP_IF_LOOPBACK) != 0`
   - `is_up       = (d->flags & PCAP_IF_UP) != 0`
   - `is_running  = (d->flags & PCAP_IF_RUNNING) != 0`
5. **Two-Pass Address Collection (`collect_addresses()`):** `libpcap` includes non-IP entries in `d->addresses` (such as `AF_PACKET` link-layer MAC addresses or netlink entries). `collect_addresses()` runs two passes over `d->addresses` using `bedrock_format_sockaddr()`:
   - **Pass 1:** Counts only `AF_INET` and `AF_INET6` addresses that `bedrock_format_sockaddr()` can format.
   - **Pass 2:** Allocates the exact `char **` array once with `calloc(count, sizeof(*addrs))` (avoiding repeated `realloc()` calls) and duplicates each formatted IP string. If any allocation fails mid-loop, it frees every string allocated so far and returns `BEDROCK_ERR_NOMEM`.
6. **Release `libpcap` List:** Calls `pcap_freealldevs(alldevs)` before returning `BEDROCK_OK`.

### Address Formatting (`format_addr.c`)

`bedrock_format_sockaddr(const struct sockaddr *sa, char *buf, size_t buflen)` handles:

- **`AF_INET`:** Casts to `const struct sockaddr_in *` and formats `sin_addr` via `inet_ntop(AF_INET, ...)`.
- **`AF_INET6`:** Casts to `const struct sockaddr_in6 *` and formats `sin6_addr` via `inet_ntop(AF_INET6, ...)`.
- **All other families (`AF_PACKET`, `AF_UNSPEC`, etc.):** Returns `0` so `collect_addresses()` skips them cleanly.

### Deep Cleanup (`free.c`)

`bedrock_free_interfaces(bedrock_iface_list_t *list)` iterates over `list->count` items, freeing `name`, `description`, each string in `addresses[j]`, `addresses` itself, and `list->items`. It then sets `list->items = NULL` and `list->count = 0`, making double-freeing or calling it on `NULL` a safe no-op.

---

## Memory Ownership & Error-Path Cleanup Guarantees

Bedrock is written in strict C11 (`-std=c11`) with zero reliance on POSIX-only extensions like `strdup()`. Internally, `src/internal/string.c` implements `bedrock_dup_string()` using `strlen()`, `malloc()`, and `memcpy()` so every string stored inside `struct bedrock_session` or `bedrock_iface_t` is independently heap-owned.

Three invariants protect callers from memory leaks and dangling pointers:

1. **Zero-Initialized Allocations (`calloc`):** Both `open_live.c`, `open_file.c`, and `list.c` allocate structs with `calloc(1, ...)`. If an allocation fails mid-way (for example, `bedrock_dup_string(d->description)` fails on the 4th interface in `list.c`), calling `bedrock_free_interfaces(out_list)` safely frees only the non-NULL pointers allocated so far.
2. **Cleared Output Pointers on Entry:** `bedrock_open()`, `bedrock_open_file()`, and `bedrock_list_interfaces()` all reset their output parameters (`*out_session = NULL`, `out_list->items = NULL`, `out_list->count = 0`) before doing any work. A caller's cleanup block can unconditionally call `bedrock_close(sess)` and `bedrock_free_interfaces(&list)` without tracking partial-init flags.
3. **Two-Pass Address Rollback:** In `collect_addresses()`, if `bedrock_dup_string(tmp)` fails at index `idx`, the function explicitly loops `0 .. idx - 1` to free every already-duplicated address string and the `addrs` array before returning `BEDROCK_ERR_NOMEM`.

---

## Copy-Pasteable C11 Examples

### Example 4: Auto-Selecting a Ready Capture Interface

This helper inspects `bedrock_list_interfaces()`, skips loopback and down interfaces, prints the chosen interface's IPv4/IPv6 addresses, and opens a live session on it:

```c
#include "bedrock.h"
#include <stdio.h>
#include <string.h>

static int pick_first_active_iface(char *out_name, size_t out_sz) {
    char err[BEDROCK_ERRBUF_SIZE];
    bedrock_iface_list_t list;

    if (bedrock_list_interfaces(&list, err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "Interface scan failed: %s\n", err);
        return -1;
    }

    int found = 0;
    for (size_t i = 0; i < list.count; i++) {
        const bedrock_iface_t *it = &list.items[i];
        if (!it->is_loopback && it->is_up && it->is_running) {
            snprintf(out_name, out_sz, "%s", it->name);
            printf("Selected interface: %s (%zu addresses)\n",
                   it->name, it->address_count);
            for (size_t j = 0; j < it->address_count; j++) {
                printf("  - %s\n", it->addresses[j]);
            }
            found = 1;
            break;
        }
    }

    bedrock_free_interfaces(&list);
    return found ? 0 : -1;
}

int main(void) {
    char iface[64];
    if (pick_first_active_iface(iface, sizeof(iface)) != 0) {
        fprintf(stderr, "No active non-loopback interface found.\n");
        return 1;
    }

    char err[BEDROCK_ERRBUF_SIZE];
    bedrock_session_t *sess = NULL;
    if (bedrock_open(iface, NULL, &sess, err, sizeof(err)) != BEDROCK_OK) {
        fprintf(stderr, "Open failed on %s: %s\n", iface, err);
        return 1;
    }

    printf("Capture session active on %s (DLT=%s)\n",
           bedrock_session_iface(sess),
           bedrock_session_datalink_name(sess));

    bedrock_close(sess);
    return 0;
}
```

### Example 1: List All Host Interfaces, Flags, and IP Addresses

```c
#include "bedrock.h"
#include <stdio.h>

int main(void) {
    char err[BEDROCK_ERRBUF_SIZE];
    bedrock_iface_list_t list;

    bedrock_status_t st = bedrock_list_interfaces(&list, err, sizeof(err));
    if (st != BEDROCK_OK) {
        fprintf(stderr, "Failed to list interfaces (%s): %s\n",
                bedrock_strerror(st), err);
        return 1;
    }

    printf("Discovered %zu interfaces:\n", list.count);
    for (size_t i = 0; i < list.count; i++) {
        const bedrock_iface_t *iface = &list.items[i];
        printf("  %-12s [UP=%d RUN=%d LO=%d]",
               iface->name, iface->is_up, iface->is_running, iface->is_loopback);
        if (iface->description != NULL) {
            printf(" (%s)", iface->description);
        }
        printf("\n");

        for (size_t j = 0; j < iface->address_count; j++) {
            printf("      addr: %s\n", iface->addresses[j]);
        }
    }

    bedrock_free_interfaces(&list);
    return 0;
}
```

### Example 2: Open a Live Session with Custom `bedrock_config_t` & Error Handling

```c
#include "bedrock.h"
#include <stdio.h>

int main(int argc, char **argv) {
    const char *iface = (argc > 1) ? argv[1] : "eth0";
    char err[BEDROCK_ERRBUF_SIZE];
    bedrock_session_t *sess = NULL;

    bedrock_config_t cfg = bedrock_config_default();
    cfg.snaplen = 2048;      /* Capture up to 2 KiB per frame */
    cfg.promiscuous = 0;     /* Non-promiscuous mode */
    cfg.timeout_ms = 250;    /* 250 ms read timeout */

    bedrock_status_t st = bedrock_open(iface, &cfg, &sess, err, sizeof(err));
    if (st == BEDROCK_ERR_PERMISSION) {
        fprintf(stderr, "Permission denied opening %s. Try sudo or CAP_NET_RAW.\n", iface);
        return 1;
    } else if (st == BEDROCK_ERR_NOT_FOUND) {
        fprintf(stderr, "Interface '%s' was not found on this host.\n", iface);
        return 1;
    } else if (st != BEDROCK_OK) {
        fprintf(stderr, "Open failed [%s]: %s\n", bedrock_strerror(st), err);
        return 1;
    }

    printf("Session ready: iface=%s dlt=%s filter=%s\n",
           bedrock_session_iface(sess),
           bedrock_session_datalink_name(sess),
           bedrock_session_filter(sess) ? bedrock_session_filter(sess) : "(none)");

    bedrock_close(sess);
    return 0;
}
```

### Example 3: Unified Live-or-Offline Session Opener

```c
#include "bedrock.h"
#include <stdio.h>
#include <string.h>

static bedrock_status_t open_source(const char *source,
                                    int is_file,
                                    bedrock_session_t **out_sess,
                                    char *err,
                                    size_t err_sz) {
    if (is_file) {
        return bedrock_open_file(source, out_sess, err, err_sz);
    }
    return bedrock_open(source, NULL, out_sess, err, err_sz);
}

int main(int argc, char **argv) {
    if (argc < 3) {
        fprintf(stderr, "Usage: %s <--live iface | --file path.pcap>\n", argv[0]);
        return 1;
    }

    int is_file = (strcmp(argv[1], "--file") == 0);
    char err[BEDROCK_ERRBUF_SIZE];
    bedrock_session_t *sess = NULL;

    bedrock_status_t st = open_source(argv[2], is_file, &sess, err, sizeof(err));
    if (st != BEDROCK_OK) {
        fprintf(stderr, "Cannot open %s: %s (%s)\n",
                argv[2], bedrock_strerror(st), err);
        return 1;
    }

    printf("Opened %s (%s) with datalink %s\n",
           bedrock_session_iface(sess),
           is_file ? "offline" : "live",
           bedrock_session_datalink_name(sess));

    bedrock_close(sess);
    return 0;
}
```

---

## Troubleshooting Session & Interface Issues

| Symptom | Likely Cause | Fix |
| :--- | :--- | :--- |
| **`bedrock_open` returns `BEDROCK_ERR_INVALID_ARG` with `"snaplen must be positive"`** | `bedrock_config_t` was zero-initialized (`{0}`) instead of initialized with `bedrock_config_default()`. | Always start from `bedrock_config_default()` and override specific fields. |
| **`bedrock_open_file` returns `BEDROCK_ERR_PCAP` on an existing file** | File is empty, truncated, or not a valid `.pcap` / `.pcapng` capture. | Verify the file starts with a valid PCAP magic number (`0xa1b2c3d4` or `0xd4c3b2a1`). |
| **`bedrock_list_interfaces` returns `address_count == 0` for `mon0`** | Monitor-mode interfaces have no IPv4/IPv6 addresses; only `AF_PACKET` MAC entries exist. | Expected behavior—`format_addr.c` intentionally skips non-IP address families. |
| **`is_up == 1` but `is_running == 0`** | Interface is administratively UP (`ip link set dev eth0 up`), but no carrier/cable/association is active. | Check physical cable or Wi-Fi association (`ethtool` / `iw dev`). |
| **`bedrock_session_datalink_name` returns `"unknown"`** | `pcap_datalink_val_to_name()` did not recognize the numeric DLT constant. | Upgrade `libpcap` or inspect the interface's link type with `tcpdump -L -i <iface>`. |
