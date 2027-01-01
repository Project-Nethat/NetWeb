/**
 * Layman short & long descriptions for every level of the .bedins protocol hierarchy.
 * Helps complete beginners understand *why* each layer and packet family exists.
 */
export const HIERARCHY_DOCS = {
  Link: {
    short: 'Virtual & OS-level capture headers',
    long: 'Sometimes packets do not come from a standard Ethernet cable or Wi-Fi radio — for example, localhost self-talk or Linux capturing across every interface at once. This family holds those helper wrappers.',
  },
  'Link/Loopback': {
    short: 'Localhost (127.0.0.1) self-communication',
    long: 'Lets programs on the same machine talk over standard network sockets without touching any physical hardware.',
  },
  'Link/LinuxSLL': {
    short: 'Linux "any interface" cooked capture wrapper',
    long: 'Provides a single uniform header when capturing simultaneously from mixed Ethernet, Wi-Fi, and tunnel interfaces.',
  },
  Ethernet: {
    short: 'Wired LAN framing & local discovery (L2)',
    long: 'Ethernet is the local delivery system for wired networks. Every packet traveling across a switch or LAN cable carries an Ethernet frame to reach the next physical device on the wire.',
  },
  'Ethernet/Frame': {
    short: 'Base Ethernet II envelope (MAC addresses + EtherType)',
    long: 'Stamps every wired packet with sender/receiver MAC addresses and an EtherType code announcing what protocol rides inside.',
  },
  'Ethernet/ARP': {
    short: 'IP-to-MAC address lookup',
    long: 'Network cards cannot deliver packets to IP addresses directly — they need hardware MAC addresses. ARP finds out which MAC owns an IP on your local LAN.',
  },
  'Ethernet/VLAN': {
    short: 'Logical network separation tags (802.1Q)',
    long: 'Lets one physical switch cable carry multiple isolated networks (e.g. Guest, Staff, IoT) by stamping each frame with a VLAN ID.',
  },
  'Ethernet/EAPOL': {
    short: 'Network authentication & WPA handshakes (802.1X)',
    long: 'Carries login and encryption key negotiation messages before a device is granted full access to a Wi-Fi or wired network.',
  },
  'Ethernet/LLDP': {
    short: 'Switch & neighbor discovery broadcasts',
    long: 'Wired switches and servers use LLDP to tell their direct neighbors who they are, making automatic wiring maps possible.',
  },
  'Ethernet/WoL': {
    short: 'Remote wake-up magic packets',
    long: 'Allows waking sleeping PCs over the local LAN by sending a special repeated MAC pattern.',
  },
  WiFi: {
    short: 'Wireless IEEE 802.11 radio frames',
    long: 'Wi-Fi shares open air instead of a private wire, so it needs extra frames to advertise networks, coordinate airtime, confirm deliveries, save battery, and encrypt traffic.',
  },
  'WiFi/Radiotap': {
    short: 'Physical radio metadata (signal, channel, rate)',
    long: 'Prepended by monitor-mode Wi-Fi drivers to record signal strength (dBm), frequency, and speed alongside each raw 802.11 frame.',
  },
  'WiFi/Beacon': {
    short: 'Access point heartbeat advertisements',
    long: 'Broadcast roughly 10 times a second so phones and laptops can discover nearby Wi-Fi networks, channels, and security types.',
  },
  'WiFi/Management': {
    short: 'Scanning, joining, roaming & disconnecting',
    long: 'Handles the full Wi-Fi relationship lifecycle: probing for networks, authenticating, associating, coordinating roaming, and disconnecting.',
  },
  'WiFi/Control': {
    short: 'Airtime traffic lights & delivery receipts',
    long: 'Tiny frames (RTS, CTS, ACK, BlockAck) that prevent two Wi-Fi devices from talking over each other and confirm frames arrived cleanly.',
  },
  'WiFi/Data': {
    short: 'Actual user traffic & power-save signals',
    long: 'Carries encrypted web traffic, WPA handshakes, and zero-byte sleep/wake notifications between clients and access points.',
  },
  IP: {
    short: 'Internet addressing, routing & transport (L3–L7)',
    long: 'The IP family moves packets globally across routers, ensures reliable or fast delivery (TCP/UDP), and carries everyday apps like web browsing, DNS, email, and IoT messaging.',
  },
  'IP/IPv4': { short: 'Classic 32-bit global routing envelope', long: 'Connects devices across separate networks and the internet using dotted IPv4 addresses.' },
  'IP/IPv6': { short: 'Modern 128-bit global routing envelope', long: 'Successor to IPv4 with vastly more addresses and cleaner headers.' },
  'IP/GRE':  { short: 'Lightweight IP tunneling wrapper', long: 'Carries one packet protocol wrapped inside another IP packet between routers.' },
  'IP/ICMP': { short: 'IPv4 ping & error diagnostics', long: 'Reports unreachable hosts, expired TTLs, and powers ping/traceroute.' },
  'IP/ICMPv6': { short: 'IPv6 diagnostics & neighbor discovery', long: 'Handles ping6, errors, and replaces ARP on IPv6 networks.' },
  'IP/IGMP': { short: 'IPv4 multicast group membership', long: 'Tells routers which devices want to receive shared multicast streams.' },
  'IP/SCTP': { short: 'Multi-homed message transport', long: 'Combines TCP reliability with clean message framing and link failover.' },
  'IP/TCP':  { short: 'Reliable, ordered connections', long: 'Guarantees bytes arrive intact and in order for web, SSH, email, and file transfers.' },
  'IP/TCP/HTTP': { short: 'Web requests & APIs', long: 'Plain-text browser and REST API messages.' },
  'IP/TCP/TLS':  { short: 'Encrypted HTTPS security', long: 'Encrypts TCP sessions and verifies server certificates.' },
  'IP/TCP/SSH':  { short: 'Encrypted remote terminal', long: 'Secure command-line access over untrusted networks.' },
  'IP/TCP/FTP':  { short: 'Classic file transfers', long: 'Plain-text file upload and download commands.' },
  'IP/TCP/SMTP': { short: 'Email delivery', long: 'Transfers outgoing mail between servers.' },
  'IP/TCP/MQTT': { short: 'IoT & smart-home messaging', long: 'Ultra-light publish/subscribe protocol for sensors.' },
  'IP/UDP':  { short: 'Fast, lightweight datagrams', long: 'Sends messages immediately with minimal overhead — ideal for lookups, audio, and discovery.' },
  'IP/UDP/DNS':    { short: 'Domain name lookups', long: 'Translates human-readable names like example.com into IP addresses.' },
  'IP/UDP/DHCP':   { short: 'Automatic IP assignment', long: 'Leases IP addresses, gateways, and DNS servers when devices join a network.' },
  'IP/UDP/NTP':    { short: 'Clock synchronization', long: 'Keeps system clocks accurate for encryption, logs, and certificates.' },
  'IP/UDP/Syslog': { short: 'Centralized device logging', long: 'Streams plain-text status and error logs from routers and servers.' },
  'IP/UDP/SNMP':   { short: 'Network hardware monitoring', long: 'Polls health counters and receives fault traps from switches and routers.' },
  'IP/UDP/mDNS':   { short: 'Zero-config .local discovery', long: 'Finds printers, Chromecast, and AirDrop devices without a DNS server.' },
  'IP/UDP/SSDP':   { short: 'UPnP smart-device discovery', long: 'Announces smart TVs, consoles, and routers on local Wi-Fi.' },
};

export function getHierarchyDoc(path) {
  return HIERARCHY_DOCS[path] || { short: path, long: '' };
}
