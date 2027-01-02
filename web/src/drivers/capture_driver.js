/** Driver for Bedrock capture, BPF filters, virtual interfaces & decoded packets. */

export function createCaptureDriver(http) {
  return {
    listInterfaces: () => http.get('/api/interfaces'),
    listVirtualInterfaces: () => http.get('/api/interfaces/virtual'),
    createVirtualInterface: (spec) => http.post('/api/interfaces/virtual', spec),
    deleteVirtualInterface: (name) => http.post('/api/interfaces/delete', { name }),
    setInterfaceState: (name, up) => http.post('/api/interfaces/state', { name, up: up ? 1 : 0 }),
    renameInterface: (name, newName) => http.post('/api/interfaces/rename', { name, new_name: newName }),
    setInterfaceChannel: (name, channel) => http.post('/api/interfaces/channel', { name, channel: Number(channel) }),
    listRfkill: () => http.get('/api/interfaces/rfkill'),
    setRfkill: (target, block) => http.post('/api/interfaces/rfkill', { target: String(target), block: block ? 1 : 0 }),
    listPresets: () => http.get('/api/filters/presets'),
    validateFilter: (filter) => http.post('/api/filter/validate', { filter }),
    getStatus: () => http.get('/api/status'),
    getStats: () => http.get('/api/stats'),
    getPackets: (since = 0, limit = 50) => http.get(`/api/packets?since=${since}&limit=${limit}`),
    getPacketsPage: (offset = 0, limit = 50) => http.get(`/api/packets/page?offset=${offset}&limit=${limit}`),
    getConversation: (a, b, limit = 300) =>
      http.get(`/api/capture/conversation?a=${encodeURIComponent(a || '')}&b=${encodeURIComponent(b || '')}&limit=${limit}`),
    savePcap: (path) => http.post('/api/capture/save', { path }),
    uploadPcap: async (file) => {
      const res = await fetch('/api/capture/upload', { method: 'POST', body: file });
      const data = await res.json();
      if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`);
      return data;
    },
    downloadPcapUrl: () => '/api/capture/download',
    start: (payload) => http.post('/api/capture/start', payload),
    stop: () => http.post('/api/capture/stop', {}),
    applyFilter: (filter) => http.post('/api/capture/filter', { filter }),
    clear: () => http.post('/api/capture/clear', {}),
  };
}
