# IEEE 802.3 (Ethernet) & Layer-2 Overview

**Ethernet (IEEE 802.3)** is the standard Layer-2 framing used on wired LANs, USB tethering (`enp3s0f4u3`, `rndis`), virtual bridges/veths, and managed Wi-Fi interfaces (`wlp1s0`).

## Why MAC Addresses Have Special Bits

Every Ethernet/Wi-Fi MAC address is 48 bits (6 bytes), e.g., `6c:4f:89:93:e7:c6`:
- **First 3 bytes (`6c:4f:89`):** OUI (Organizationally Unique Identifier) assigned to the hardware vendor.
- **Last 3 bytes (`93:e7:c6`):** Device-specific NIC identifier.
- **Bit 0 of byte 0 (`0x01`):** `0` = Unicast (one device), `1` = Multicast (group) or Broadcast (`ff:ff:ff:ff:ff:ff`).
- **Bit 1 of byte 0 (`0x02`):** `0` = Globally unique factory MAC, `1` = Locally Administered / Randomized MAC (used by modern Android/iOS privacy randomization and custom lab MACs like `02:ca:fe:ba:be:01`).

## Encapsulation & MTU

Standard Ethernet II carries up to **1,500 bytes** of Layer-3 payload (`MTU = 1500`), wrapped in a 14-byte header (`Dst MAC + Src MAC + EtherType`), plus a 4-byte hardware FCS (usually stripped by the NIC before `libpcap` sees it).
