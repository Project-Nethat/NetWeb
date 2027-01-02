# 802.11 Probe Response (Trail ID 5021)

A **Probe Response (`wifi_fc == 0x50`)** is an Access Point's direct unicast reply to a client's Probe Request. It carries nearly the exact same payload as a Beacon, but is addressed specifically to the scanning client (`addr1 = client MAC`).

## Complete Field Breakdown

| Field | Size | Typical Value | Purpose |
| :--- | :--- | :--- | :--- |
| `fc` | 2 B | `0x0050` | Management (`0`), Subtype `5` (Probe Response). |
| `duration` | 2 B | `314` | Airtime reservation in microseconds. |
| `addr1` (DA) | 6 B | Scanning Client MAC | The `addr2` from the client's Probe Request. |
| `addr2` (SA) | 6 B | AP Radio MAC | AP's transmitter MAC. |
| `addr3` (BSSID) | 6 B | AP BSSID | AP's BSSID. |
| `seq_ctrl` | 2 B | `0`+ | Sequence control. |
| `timestamp` | 8 B | `0`+ | AP TSF microsecond clock. |
| `beacon_interval` | 2 B | `100` | Beacon interval in TU (`102.4 ms`). |
| `capabilities` | 2 B | `0x0401` | ESS + Short Slot Time (add `0x0010` for Privacy). |

### Information Elements

- **Tag `0` (`SSID`):** Must match the SSID the client probed for (or any SSID if responding to a wildcard `00 00` Probe Request).
- **Tag `1` (`Supported Rates`)** & **Tag `3` (`DS Channel`)** & **Tag `48` (`RSN`)**.

## Paired Actions in Readwire

- From a Probe Response, you can run **Clone as Beacon (`5010`)**, **Send Probe Request (`5020`)**, or **Send Deauth Frame (`5031`)**.
- When sending a Probe Request (`5020`), the **Replies** panel below the Inject builder automatically filters and displays incoming Probe Responses addressed to your `addr2`.
