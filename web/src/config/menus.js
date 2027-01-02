/** Desktop Menu Bar definitions (File, Edit, View, Capture, Terminal, Tools, Help). */

export function buildMenus({ commands, store }) {
  const item = (id, label, icon, shortcut, extra = {}) => ({
    label,
    icon,
    shortcut,
    action: () => commands.run(id),
    disabled: () => {
      const c = commands.get(id);
      return c?.isEnabled ? !c.isEnabled() : false;
    },
    ...extra,
  });

  return [
    {
      id: 'file',
      label: 'File',
      items: () => [],
    },
    {
      id: 'capture',
      label: 'Capture',
      items: () => [],
    },
    {
      id: 'edit',
      label: 'Edit',
      items: () => [],
    },
    {
      id: 'view',
      label: 'View',
      items: () => [],
    },
    {
      id: 'terminal',
      label: 'Terminal',
      items: () => [],
    },
    {
      id: 'tools',
      label: 'Tools',
      items: () => [],
    },
    {
      id: 'wiki',
      label: 'Wiki',
      items: () => [],
    },
  ];
}
