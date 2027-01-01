/**
 * Hierarchical & Interactive BPF Filter Presets.
 * Presets with `params: [{ key, label, placeholder, default }]` prompt the user
 * interactively and substitute `{key}` into `template` to produce the BPF expression.
 */

export const FILTER_PRESET_TREE = [
  {
    id: 'wifi',
    label: 'Wi-Fi (802.11)',
    desc: 'Wireless management, control, data, BSSID, and WPA handshake filters (for monitor interfaces like mon0).',
    children: [
      {
        id: 'wifi-mgmt',
        label: 'Management Frames',
        desc: 'Beacons, Probes, Auth, Deauth, Association, and Action frames.',
        presets: [
          { id: 'w-mgt', label: 'All Management Frames', template: 'wlan type mgt', desc: 'Shows every 802.11 management frame.' },
          { id: 'w-beacon', label: 'Beacons Only', template: 'wlan type mgt subtype beacon', desc: 'Access point periodic advertisements.' },
          { id: 'w-preq', label: 'Probe Requests', template: 'wlan type mgt subtype probe-req', desc: 'Client devices scanning for nearby SSIDs.' },
          { id: 'w-presp', label: 'Probe Responses', template: 'wlan type mgt subtype probe-resp', desc: 'AP replies to client Probe Requests.' },
          { id: 'w-auth', label: 'Authentication', template: 'wlan type mgt subtype auth', desc: '802.11 Open/SAE authentication frames.' },
          { id: 'w-deauth', label: 'Deauth & Disassoc', template: 'wlan type mgt subtype deauth or wlan type mgt subtype disassoc', desc: 'Forced disconnects and kick frames.' },
          { id: 'w-assoc', label: 'Assoc Req & Resp', template: 'wlan type mgt subtype assoc-req or wlan type mgt subtype assoc-resp', desc: 'Client-to-AP association negotiation.' },
          { id: 'w-action', label: 'Action Frames', template: 'wlan type mgt subtype action', desc: '802.11k/v/r, BlockAck setup, and spectrum actions.' },
        ],
      },
      {
        id: 'wifi-ctrl',
        label: 'Control & Data',
        desc: 'RTS/CTS/ACK airtime control and Data / QoS Data frames.',
        presets: [
          { id: 'w-ctl', label: 'All Control Frames', template: 'wlan type ctl', desc: 'RTS, CTS, ACK, and BlockAck frames.' },
          { id: 'w-rtscts', label: 'RTS / CTS Only', template: 'wlan type ctl subtype rts or wlan type ctl subtype cts', desc: 'Channel reservation handshakes.' },
          { id: 'w-data', label: 'All Data Frames', template: 'wlan type data', desc: 'Carries L2/IP payloads over Wi-Fi.' },
          { id: 'w-qos', label: 'QoS Data Only', template: 'wlan type data subtype qos-data', desc: 'WMM prioritized Wi-Fi data frames.' },
          { id: 'w-eapol', label: 'WPA/WPA2/WPA3 EAPOL', template: 'ether proto 0x888e', desc: '4-Way Handshake key exchange frames.' },
        ],
      },
      {
        id: 'wifi-addr',
        label: 'By Radio MAC / BSSID',
        desc: 'Filter Wi-Fi traffic involving a specific AP BSSID or station MAC.',
        presets: [
          {
            id: 'w-bssid',
            label: 'Specific BSSID (AP)',
            template: 'wlan addr3 {bssid}',
            desc: 'Matches frames belonging to a specific Access Point BSSID.',
            params: [{ key: 'bssid', label: 'BSSID MAC', placeholder: '28:b3:71:2c:59:28', default: '02:de:ad:be:ef:01' }],
          },
          {
            id: 'w-sa',
            label: 'Specific Transmitter (SA)',
            template: 'wlan addr2 {mac}',
            desc: 'Matches frames transmitted by a specific Wi-Fi radio.',
            params: [{ key: 'mac', label: 'Transmitter MAC', placeholder: 'aa:bb:cc:dd:ee:ff' }],
          },
          {
            id: 'w-da',
            label: 'Specific Receiver (DA)',
            template: 'wlan addr1 {mac}',
            desc: 'Matches frames addressed to a specific Wi-Fi radio.',
            params: [{ key: 'mac', label: 'Receiver MAC', placeholder: 'ff:ff:ff:ff:ff:ff', default: 'ff:ff:ff:ff:ff:ff' }],
          },
          {
            id: 'w-any-mac',
            label: 'Any Role for MAC',
            template: 'wlan host {mac}',
            desc: 'Matches a Wi-Fi MAC in any address field.',
            params: [{ key: 'mac', label: 'Wi-Fi MAC', placeholder: 'aa:bb:cc:dd:ee:ff' }],
          },
        ],
      },
    ],
  },
  {
    id: 'l2',
    label: 'Ethernet & L2',
    desc: 'Link-layer MAC, ARP, VLAN, Broadcast, and EtherType filters.',
    presets: [
      { id: 'l2-arp', label: 'ARP Only', template: 'arp', desc: 'Address Resolution Protocol requests and replies.' },
      { id: 'l2-bcast', label: 'Broadcast Frames', template: 'ether broadcast', desc: 'Traffic sent to ff:ff:ff:ff:ff:ff.' },
      { id: 'l2-mcast', label: 'Multicast Frames', template: 'ether multicast', desc: 'Multicast group traffic.' },
      { id: 'l2-vlan', label: '802.1Q VLAN Tagged', template: 'vlan', desc: 'Frames carrying a VLAN tag.' },
      { id: 'l2-lldp', label: 'LLDP Discovery', template: 'ether proto 0x88cc', desc: 'Link Layer Discovery Protocol neighbor announcements.' },
      {
        id: 'l2-mac',
        label: 'Specific Ethernet MAC',
        template: 'ether host {mac}',
        desc: 'Traffic to or from a specific hardware MAC.',
        params: [{ key: 'mac', label: 'MAC Address', placeholder: '02:00:00:00:00:01' }],
      },
      {
        id: 'l2-etype',
        label: 'Custom EtherType',
        template: 'ether proto {etype}',
        desc: 'Match a custom 16-bit EtherType (e.g. 0x0806, 0x888e).',
        params: [{ key: 'etype', label: 'EtherType (hex)', placeholder: '0x888e', default: '0x888e' }],
      },
    ],
  },
  {
    id: 'ip',
    label: 'IPv4 & IPv6',
    desc: 'Network-layer host, subnet, conversation pair, and IPv6 filters.',
    children: [
      {
        id: 'ip-v4',
        label: 'IPv4 Hosts & Subnets',
        desc: 'Interactive IPv4 host, direction, pair, and CIDR subnet filters.',
        presets: [
          { id: 'ip4-all', label: 'All IPv4 Traffic', template: 'ip', desc: 'Every IPv4 packet.' },
          {
            id: 'ip4-host',
            label: 'Single Host (Either Dir)',
            template: 'host {ip}',
            desc: 'All traffic to or from an IPv4 address.',
            params: [{ key: 'ip', label: 'IPv4 Address', placeholder: '192.168.1.1' }],
          },
          {
            id: 'ip4-src',
            label: 'Source Host Only',
            template: 'src host {ip}',
            desc: 'Packets originating from this IP.',
            params: [{ key: 'ip', label: 'Source IP', placeholder: '192.168.1.50' }],
          },
          {
            id: 'ip4-dst',
            label: 'Destination Host Only',
            template: 'dst host {ip}',
            desc: 'Packets destined for this IP.',
            params: [{ key: 'ip', label: 'Destination IP', placeholder: '8.8.8.8' }],
          },
          {
            id: 'ip4-pair',
            label: 'Conversation Between Two Hosts',
            template: 'host {ip1} and host {ip2}',
            desc: 'Only traffic exchanged between two specific IPs.',
            params: [
              { key: 'ip1', label: 'Host A IP', placeholder: '192.168.1.10' },
              { key: 'ip2', label: 'Host B IP', placeholder: '192.168.1.1' },
            ],
          },
          {
            id: 'ip4-net',
            label: 'Subnet (CIDR)',
            template: 'net {cidr}',
            desc: 'Traffic matching a CIDR network block.',
            params: [{ key: 'cidr', label: 'Network CIDR', placeholder: '192.168.1.0/24', default: '192.168.1.0/24' }],
          },
        ],
      },
      {
        id: 'ip-v6',
        label: 'IPv6 & ICMPv6',
        desc: 'IPv6 traffic and Neighbor Discovery.',
        presets: [
          { id: 'ip6-all', label: 'All IPv6 Traffic', template: 'ip6', desc: 'Every IPv6 packet.' },
          { id: 'ip6-icmp', label: 'ICMPv6 / NDP', template: 'icmp6', desc: 'Router/Neighbor Solicitations & Advertisements.' },
        ],
      },
    ],
  },
  {
    id: 'l4',
    label: 'Transport (TCP / UDP / ICMP)',
    desc: 'Port numbers, port ranges, TCP handshake flags, and ICMP diagnostics.',
    children: [
      {
        id: 'l4-tcp',
        label: 'TCP & Flags',
        desc: 'TCP connections, handshakes, resets, and port ranges.',
        presets: [
          { id: 'tcp-all', label: 'All TCP', template: 'tcp', desc: 'All TCP segments.' },
          {
            id: 'tcp-port',
            label: 'Specific TCP Port',
            template: 'tcp port {port}',
            desc: 'Matches source or destination TCP port.',
            params: [{ key: 'port', label: 'TCP Port', placeholder: '443', default: '443' }],
          },
          {
            id: 'tcp-range',
            label: 'TCP Port Range',
            template: 'tcp portrange {p1}-{p2}',
            desc: 'Matches a contiguous range of TCP ports.',
            params: [
              { key: 'p1', label: 'Start Port', placeholder: '8000', default: '8000' },
              { key: 'p2', label: 'End Port', placeholder: '9000', default: '9000' },
            ],
          },
          { id: 'tcp-syn', label: 'TCP SYN Only (New Connections)', template: 'tcp[tcpflags] & (tcp-syn|tcp-ack) == tcp-syn', desc: 'Initial connection attempts / SYN scans.' },
          { id: 'tcp-synack', label: 'TCP SYN+ACK (Accepted)', template: 'tcp[tcpflags] & (tcp-syn|tcp-ack) == (tcp-syn|tcp-ack)', desc: 'Server accepting a TCP connection.' },
          { id: 'tcp-rst', label: 'TCP RST (Refused / Aborted)', template: 'tcp[tcpflags] & tcp-rst != 0', desc: 'Connection resets and closed-port responses.' },
          { id: 'tcp-fin', label: 'TCP FIN (Teardown)', template: 'tcp[tcpflags] & tcp-fin != 0', desc: 'Graceful connection close segments.' },
        ],
      },
      {
        id: 'l4-udp',
        label: 'UDP & ICMP',
        desc: 'Stateless datagrams, ping, and unreachable messages.',
        presets: [
          { id: 'udp-all', label: 'All UDP', template: 'udp', desc: 'All UDP datagrams.' },
          {
            id: 'udp-port',
            label: 'Specific UDP Port',
            template: 'udp port {port}',
            desc: 'Matches source or destination UDP port.',
            params: [{ key: 'port', label: 'UDP Port', placeholder: '53', default: '53' }],
          },
          { id: 'icmp-all', label: 'All ICMP', template: 'icmp', desc: 'Ping, traceroute, and error messages.' },
          { id: 'icmp-ping', label: 'ICMP Echo (Ping)', template: 'icmp[icmptype] == icmp-echo or icmp[icmptype] == icmp-echoreply', desc: 'Ping requests and replies only.' },
        ],
      },
    ],
  },
  {
    id: 'l7',
    label: 'Application (L7)',
    desc: 'Common application protocols by standard port.',
    presets: [
      { id: 'app-dns', label: 'DNS (Port 53)', template: 'port 53', desc: 'Domain name lookups and responses.' },
      { id: 'app-http', label: 'HTTP (80 / 8080)', template: 'tcp port 80 or tcp port 8080', desc: 'Unencrypted web traffic.' },
      { id: 'app-tls', label: 'HTTPS / TLS (443)', template: 'tcp port 443', desc: 'Encrypted TLS handshakes and data.' },
      { id: 'app-dhcp', label: 'DHCP (67 / 68)', template: 'udp port 67 or udp port 68', desc: 'IP address lease discovery and assignment.' },
      { id: 'app-mdns', label: 'mDNS (5353)', template: 'udp port 5353', desc: 'Local .local device discovery.' },
      { id: 'app-ssh', label: 'SSH (22)', template: 'tcp port 22', desc: 'Encrypted remote shell sessions.' },
      { id: 'app-ntp', label: 'NTP (123)', template: 'udp port 123', desc: 'Network clock synchronization.' },
      { id: 'app-mqtt', label: 'MQTT (1883 / 8883)', template: 'tcp port 1883 or tcp port 8883', desc: 'IoT pub/sub broker traffic.' },
      { id: 'app-snmp', label: 'SNMP (161 / 162)', template: 'udp port 161 or udp port 162', desc: 'Network device monitoring.' },
      { id: 'app-ssdp', label: 'SSDP / UPnP (1900)', template: 'udp port 1900', desc: 'Local smart device discovery.' },
    ],
  },
  {
    id: 'sec',
    label: 'Security & Forensics',
    desc: 'High-signal security monitoring, noise exclusion, and custom combinations.',
    presets: [
      { id: 'sec-clear', label: 'Cleartext Protocols', template: 'port 21 or port 23 or port 80 or port 110 or port 143', desc: 'FTP, Telnet, HTTP, POP3, IMAP.' },
      { id: 'sec-no-ssh', label: 'Exclude SSH Noise', template: 'not tcp port 22', desc: 'Hides your own SSH management traffic.' },
      {
        id: 'sec-host-port',
        label: 'Host + Port Combo',
        template: 'host {ip} and port {port}',
        desc: 'Track a specific service on a single host.',
        params: [
          { key: 'ip', label: 'Host IP', placeholder: '192.168.1.1' },
          { key: 'port', label: 'Port', placeholder: '443', default: '443' },
        ],
      },
      {
        id: 'sec-exclude-host',
        label: 'Exclude Host',
        template: 'not host {ip}',
        desc: 'Hide all traffic to/from a noisy host.',
        params: [{ key: 'ip', label: 'Host IP to Hide', placeholder: '127.0.0.1' }],
      },
    ],
  },
];
