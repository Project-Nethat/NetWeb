# readwire-http Workbench Complete Guide

**readwire-http** (`github.com/readwire/readwire-http`) provides the embedded C11 HTTP/SSE server, Alpine Linux sandbox, Bedpy Python hook engine, and desktop-grade Web UI.

## Key Workbench Features

1. **Microsoft-Style Ribbon (`Alt+1`–`Alt+9`):** Each top menu (`File`, `Capture`, `Edit`, `View`, `Terminal`, `Tools`, `Wiki`) switches the Ribbon to grouped actions.
2. **Capture & Paging:** Displays a 50-row live tail while recording 100% of packets to disk. Use **◀ Prev 50** / **Next 50 ▶** / **Live Tail** to browse any capture size without lag.
3. **Context Menus (Packet & `.trs` Tree):**
   - **Follow Conversation:** Live packet table + interactive **Data Sent Over Time** SVG graph (right-click graph for 5 chart modes, Pause/Play, X-axis drag-to-zoom, or Bigger Dialogue).
   - **Packet Specific Actions:** Auto-crafts paired replies (`Probe Req → Probe Resp`, `ARP Req → ARP Reply`, `TCP → RST/SYN+ACK`) with peer addresses swapped and protocol defaults preserved.
   - **Translate Unencrypted Data:** Decodes printable ASCII/UTF-8 and 802.11 Supported Rates while flagging encrypted/high-entropy payloads.
   - **Edit & Send:** Loads any captured packet back into the Inject builder and recalculates TX Radiotap headers.
4. **MAC Helper Dropdown (`▾`):** Available on every MAC field in Inject and Filter Presets—lists captured APs (with Beacon SSID/channel) and Clients, with right-click **Show Basic Information** and **Follow Conversation**.
5. **Inject Replies Panel:** Below the Inject builder, automatically shows live matching replies when crafting request frames (`5020`, `5040`, `5030`, `5033`, `1010`, `3020`, `3000`).
6. **Bedpy & Alpine Terminal:** Run Python packet hooks on live traffic (`Alt+7`) or open an isolated Alpine Linux shell (`Alt+4`) with file upload and `/readwire/packets/latest.json` export.
