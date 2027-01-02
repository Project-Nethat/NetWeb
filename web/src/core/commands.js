/** Central command registry shared by MenuBar, Ribbon, ContextMenu & shortcuts. */

export function createCommandRegistry() {
  const cmds = new Map();

  return {
    register(def) {
      cmds.set(def.id, def);
    },
    get(id) {
      return cmds.get(id);
    },
    list() {
      return [...cmds.values()];
    },
    run(id, ...args) {
      const cmd = cmds.get(id);
      if (!cmd) return;
      if (typeof cmd.isEnabled === 'function' && !cmd.isEnabled(...args)) return;
      cmd.run?.(...args);
    },
  };
}
