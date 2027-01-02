#define _DEFAULT_SOURCE
#define PY_SSIZE_T_CLEAN

#include "bedpy.h"

#include <Python.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define BEDPY_MAX_SCRIPT 131072

typedef struct bedpy_inst {
    int in_use;
    uint32_t id;
    char name[48];
    char filename[128];
    char script[BEDPY_MAX_SCRIPT];
    int active;

    PyObject *globals;
    bedpy_console_line_t console[BEDPY_CONSOLE_MAX];
    uint64_t next_seq;
    size_t console_count;
} bedpy_inst_t;

struct bedpy {
    pthread_mutex_t lock;
    PyThreadState *main_tstate;
    uint32_t next_inst_id;

    bedpy_stats_cb stats_cb;
    void *stats_user;

    bedpy_inst_t *insts[BEDPY_MAX_INSTANCES];
};

static bedpy_t *g_bp = NULL;
static uint32_t g_cur_inst_id = 1; /* protected by Python GIL */

static bedpy_inst_t *find_inst_locked(bedpy_t *bp, uint32_t id) {
    if (bp == NULL) return NULL;
    for (int i = 0; i < BEDPY_MAX_INSTANCES; i++) {
        bedpy_inst_t *it = bp->insts[i];
        if (it != NULL && it->in_use && (id == 0 || it->id == id)) {
            return it;
        }
    }
    return NULL;
}

static void inst_console_push(bedpy_t *bp, uint32_t id, const char *level, const char *text) {
    if (bp == NULL || text == NULL) return;
    pthread_mutex_lock(&bp->lock);
    bedpy_inst_t *it = find_inst_locked(bp, id);
    if (it == NULL) {
        pthread_mutex_unlock(&bp->lock);
        return;
    }

    const char *p = text;
    while (*p != '\0') {
        const char *nl = strchr(p, '\n');
        size_t len = (nl != NULL) ? (size_t)(nl - p) : strlen(p);
        if (len > 0 || nl == NULL) {
            if (len >= BEDPY_LINE_LEN) len = BEDPY_LINE_LEN - 1;
            uint64_t seq = it->next_seq++;
            size_t idx = (size_t)((seq - 1) % BEDPY_CONSOLE_MAX);
            bedpy_console_line_t *line = &it->console[idx];
            line->seq = seq;
            snprintf(line->level, sizeof(line->level), "%s", level ? level : "out");
            memcpy(line->text, p, len);
            line->text[len] = '\0';
            if (it->console_count < BEDPY_CONSOLE_MAX) {
                it->console_count++;
            }
        }
        if (nl == NULL) break;
        p = nl + 1;
    }
    pthread_mutex_unlock(&bp->lock);
}

static PyObject *py_nh_write(PyObject *self, PyObject *args) {
    (void)self;
    const char *level = "out";
    const char *text = "";
    if (!PyArg_ParseTuple(args, "ss", &level, &text)) return NULL;
    if (g_bp != NULL && text[0] != '\0') {
        inst_console_push(g_bp, g_cur_inst_id, level, text);
    }
    Py_RETURN_NONE;
}

static PyObject *py_nh_write_inst(PyObject *self, PyObject *args) {
    (void)self;
    unsigned int iid = 0;
    const char *level = "out";
    const char *text = "";
    if (!PyArg_ParseTuple(args, "Iss", &iid, &level, &text)) return NULL;
    if (g_bp != NULL && text[0] != '\0') {
        inst_console_push(g_bp, (uint32_t)iid, level, text);
    }
    Py_RETURN_NONE;
}

static PyObject *py_nh_clear_inst(PyObject *self, PyObject *args) {
    (void)self;
    unsigned int iid = 0;
    if (!PyArg_ParseTuple(args, "|I", &iid)) return NULL;
    if (g_bp != NULL) {
        bedpy_inst_clear_console(g_bp, iid ? (uint32_t)iid : g_cur_inst_id);
    }
    Py_RETURN_NONE;
}

static PyObject *py_nh_stats_json(PyObject *self, PyObject *args) {
    (void)self; (void)args;
    if (g_bp == NULL || g_bp->stats_cb == NULL) return PyUnicode_FromString("{}");
    char *json = g_bp->stats_cb(g_bp->stats_user);
    if (json == NULL) return PyUnicode_FromString("{}");
    PyObject *res = PyUnicode_FromString(json);
    free(json);
    return res;
}

static PyMethodDef k_nh_methods[] = {
    {"_write", py_nh_write, METH_VARARGS, "Write line to active instance console."},
    {"_write_inst", py_nh_write_inst, METH_VARARGS, "Write line to specific instance console."},
    {"_clear_console", py_nh_clear_inst, METH_VARARGS, "Clear instance console buffer."},
    {"_stats_json", py_nh_stats_json, METH_NOARGS, "Return live stats JSON."},
    {NULL, NULL, 0, NULL}
};

static struct PyModuleDef k_nh_module = {
    PyModuleDef_HEAD_INIT,
    "_nethat_native",
    "Native bridge for the Readwire embedded Python runner.",
    -1,
    k_nh_methods,
    NULL, NULL, NULL, NULL
};

static PyObject *PyInit_nethat_native(void) {
    return PyModule_Create(&k_nh_module);
}

static const char *k_bootstrap_py =
    "import sys, types, json, socket, urllib.request, traceback\n"
    "import _nethat_native as _native\n"
    "\n"
    "class _ConsoleStream:\n"
    "    def __init__(self, level):\n"
    "        self._level = level\n"
    "        self._buf = ''\n"
    "    def write(self, s):\n"
    "        if not s: return 0\n"
    "        self._buf += str(s)\n"
    "        while '\\n' in self._buf:\n"
    "            line, self._buf = self._buf.split('\\n', 1)\n"
    "            _native._write(self._level, line if line else ' ')\n"
    "        return len(s)\n"
    "    def flush(self):\n"
    "        if self._buf:\n"
    "            _native._write(self._level, self._buf)\n"
    "            self._buf = ''\n"
    "\n"
    "sys.stdout = _ConsoleStream('out')\n"
    "sys.stderr = _ConsoleStream('err')\n"
    "\n"
    "def _make_nethat(inst_id):\n"
    "    mod = types.ModuleType('nethat')\n"
    "    all_hooks = []\n"
    "    id_hooks = {}\n"
    "    def on_packet(fn=None):\n"
    "        if fn is None:\n"
    "            def deco(f): all_hooks.append(f); return f\n"
    "            return deco\n"
    "        all_hooks.append(fn); return fn\n"
    "    def on_id(bedcode_id, fn=None):\n"
    "        bid = int(bedcode_id)\n"
    "        if fn is None:\n"
    "            def deco(f): id_hooks.setdefault(bid, []).append(f); return f\n"
    "            return deco\n"
    "        id_hooks.setdefault(bid, []).append(fn); return fn\n"
    "    def clear_hooks():\n"
    "        all_hooks.clear(); id_hooks.clear()\n"
    "    def hook_count():\n"
    "        return len(all_hooks) + sum(len(v) for v in id_hooks.values())\n"
    "    def has_id(pkt, bid):\n"
    "        return int(bid) in pkt.get('bedcode_ids', ())\n"
    "    def log(*args):\n"
    "        _native._write_inst(inst_id, 'out', ' '.join(str(a) for a in args))\n"
    "    def alert(*args):\n"
    "        _native._write_inst(inst_id, 'alert', ' '.join(str(a) for a in args))\n"
    "    def clear_console():\n"
    "        _native._clear_console(inst_id)\n"
    "    def stats():\n"
    "        try: return json.loads(_native._stats_json())\n"
    "        except Exception: return {}\n"
    "    def send_tcp(host, port, data, timeout=3.0):\n"
    "        raw = data.encode('utf-8') if isinstance(data, str) else bytes(data)\n"
    "        with socket.create_connection((host, int(port)), timeout=timeout) as s:\n"
    "            s.sendall(raw); s.settimeout(timeout)\n"
    "            try: return s.recv(4096)\n"
    "            except socket.timeout: return b''\n"
    "    def send_udp(host, port, data):\n"
    "        raw = data.encode('utf-8') if isinstance(data, str) else bytes(data)\n"
    "        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:\n"
    "            return s.sendto(raw, (host, int(port)))\n"
    "    def http_post(url, payload, timeout=5.0):\n"
    "        if isinstance(payload, (dict, list)):\n"
    "            body = json.dumps(payload).encode('utf-8'); ctype = 'application/json'\n"
    "        elif isinstance(payload, str):\n"
    "            body = payload.encode('utf-8'); ctype = 'text/plain; charset=utf-8'\n"
    "        else:\n"
    "            body = bytes(payload); ctype = 'application/octet-stream'\n"
    "        req = urllib.request.Request(url, data=body, headers={'Content-Type': ctype}, method='POST')\n"
    "        with urllib.request.urlopen(req, timeout=timeout) as r:\n"
    "            return {'status': r.status, 'body': r.read().decode('utf-8', errors='replace')}\n"
    "    def dispatch(pkt):\n"
    "        ran = set()\n"
    "        for bid in pkt.get('bedcode_ids', ()):\n"
    "            for fn in list(id_hooks.get(bid, ())):\n"
    "                if id(fn) not in ran: ran.add(id(fn)); fn(pkt)\n"
    "        for fn in list(all_hooks):\n"
    "            if id(fn) not in ran: ran.add(id(fn)); fn(pkt)\n"
    "    mod.on_packet = on_packet\n"
    "    mod.on_id = on_id\n"
    "    mod.has_id = has_id\n"
    "    mod.clear_hooks = clear_hooks\n"
    "    mod.clear_console = clear_console\n"
    "    mod.log = log\n"
    "    mod.alert = alert\n"
    "    mod.stats = stats\n"
    "    mod.send_tcp = send_tcp\n"
    "    mod.send_udp = send_udp\n"
    "    mod.http_post = http_post\n"
    "    mod._dispatch = dispatch\n"
    "    mod._hook_count = hook_count\n"
    "    return mod\n"
    "\n"
    "def _init_inst_globals(g, inst_id):\n"
    "    mod = _make_nethat(inst_id)\n"
    "    g['nethat'] = mod\n"
    "    g['alert'] = mod.alert\n"
    "    g['log'] = mod.log\n"
    "    sys.modules['nethat'] = mod\n"
    "    return mod\n";

static PyObject *g_init_inst_fn = NULL;

static void flush_py_streams(void) {
    PyObject *out = PySys_GetObject("stdout");
    if (out != NULL) { PyObject *r = PyObject_CallMethod(out, "flush", NULL); Py_XDECREF(r); }
    PyObject *err = PySys_GetObject("stderr");
    if (err != NULL) { PyObject *r = PyObject_CallMethod(err, "flush", NULL); Py_XDECREF(r); }
    PyErr_Clear();
}

static void report_py_error(bedpy_t *bp, uint32_t id, char *errbuf, size_t errbuf_size) {
    PyObject *type = NULL, *val = NULL, *tb = NULL;
    PyErr_Fetch(&type, &val, &tb);
    PyErr_NormalizeException(&type, &val, &tb);

    char msg[BEDPY_LINE_LEN];
    msg[0] = '\0';
    if (val != NULL) {
        PyObject *s = PyObject_Str(val);
        if (s != NULL) {
            const char *c = PyUnicode_AsUTF8(s);
            if (c != NULL) snprintf(msg, sizeof(msg), "%s", c);
            Py_DECREF(s);
        }
    }
    if (msg[0] == '\0') snprintf(msg, sizeof(msg), "Python error");

    PyObject *tb_mod = PyImport_ImportModule("traceback");
    if (tb_mod != NULL) {
        PyObject *fmt = PyObject_CallMethod(tb_mod, "format_exception", "OOO",
                                            type ? type : Py_None,
                                            val ? val : Py_None,
                                            tb ? tb : Py_None);
        if (fmt != NULL && PyList_Check(fmt)) {
            Py_ssize_t n = PyList_Size(fmt);
            for (Py_ssize_t i = 0; i < n; i++) {
                const char *line = PyUnicode_AsUTF8(PyList_GetItem(fmt, i));
                if (line != NULL) inst_console_push(bp, id, "err", line);
            }
            Py_DECREF(fmt);
        } else {
            inst_console_push(bp, id, "err", msg);
            PyErr_Clear();
        }
        Py_DECREF(tb_mod);
    } else {
        inst_console_push(bp, id, "err", msg);
        PyErr_Clear();
    }

    if (errbuf != NULL && errbuf_size > 0) snprintf(errbuf, errbuf_size, "%s", msg);
    Py_XDECREF(type);
    Py_XDECREF(val);
    Py_XDECREF(tb);
}

static void bind_inst_nethat_gil(bedpy_inst_t *it) {
    g_cur_inst_id = it->id;
    PyObject *nh = PyDict_GetItemString(it->globals, "nethat");
    if (nh != NULL) {
        PyObject *mods = PyImport_GetModuleDict();
        if (mods != NULL) PyDict_SetItemString(mods, "nethat", nh);
    }
}

static void update_active_gil(bedpy_inst_t *it) {
    PyObject *nh = PyDict_GetItemString(it->globals, "nethat");
    if (nh == NULL) { it->active = 0; return; }
    PyObject *res = PyObject_CallMethod(nh, "_hook_count", NULL);
    if (res != NULL) {
        it->active = (PyLong_AsLong(res) > 0);
        Py_DECREF(res);
    } else {
        PyErr_Clear();
        it->active = 0;
    }
}

static uint32_t create_inst_gil_held(bedpy_t *bp, const char *name) {
    pthread_mutex_lock(&bp->lock);
    int slot = -1;
    for (int i = 0; i < BEDPY_MAX_INSTANCES; i++) {
        if (bp->insts[i] == NULL) { slot = i; break; }
    }
    if (slot < 0) {
        pthread_mutex_unlock(&bp->lock);
        return 0;
    }

    bedpy_inst_t *it = calloc(1, sizeof(*it));
    if (it == NULL) {
        pthread_mutex_unlock(&bp->lock);
        return 0;
    }
    it->in_use = 1;
    it->id = bp->next_inst_id++;
    it->next_seq = 1;
    if (name != NULL && name[0] != '\0') {
        snprintf(it->name, sizeof(it->name), "%s", name);
    } else {
        snprintf(it->name, sizeof(it->name), "py-%u", (unsigned)it->id);
    }
    snprintf(it->filename, sizeof(it->filename), "%s.py", it->name);
    it->globals = PyDict_New();
    PyDict_SetItemString(it->globals, "__builtins__", PyEval_GetBuiltins());
    PyObject *mname = PyUnicode_FromString("__main__");
    PyDict_SetItemString(it->globals, "__name__", mname);
    Py_DECREF(mname);

    if (g_init_inst_fn != NULL) {
        PyObject *r = PyObject_CallFunction(g_init_inst_fn, "OI", it->globals, (unsigned int)it->id);
        Py_XDECREF(r);
        PyErr_Clear();
    }
    bp->insts[slot] = it;
    uint32_t out_id = it->id;
    pthread_mutex_unlock(&bp->lock);

    char hello[192];
    snprintf(hello, sizeof(hello),
             "Bedpy instance '%s' (#%u) ready. Isolated globals, hooks, and console.",
             it->name, (unsigned)out_id);
    inst_console_push(bp, out_id, "out", hello);
    return out_id;
}

bedpy_t *bedpy_create(void) {
    bedpy_t *bp = calloc(1, sizeof(*bp));
    if (bp == NULL) return NULL;
    if (pthread_mutex_init(&bp->lock, NULL) != 0) {
        free(bp);
        return NULL;
    }
    bp->next_inst_id = 1;
    g_bp = bp;

    if (!Py_IsInitialized()) {
        PyImport_AppendInittab("_nethat_native", PyInit_nethat_native);
        Py_Initialize();
    }

    PyObject *boot_g = PyDict_New();
    PyDict_SetItemString(boot_g, "__builtins__", PyEval_GetBuiltins());
    if (PyRun_String(k_bootstrap_py, Py_file_input, boot_g, boot_g) != NULL) {
        g_init_inst_fn = PyDict_GetItemString(boot_g, "_init_inst_globals");
        Py_XINCREF(g_init_inst_fn);
    } else {
        PyErr_Print();
    }
    Py_DECREF(boot_g);

    /* Create default instance #1 so single-instance API stays 100% compatible. */
    create_inst_gil_held(bp, "default");
    flush_py_streams();

    bp->main_tstate = PyEval_SaveThread();
    return bp;
}

void bedpy_destroy(bedpy_t *bp) {
    if (bp == NULL) return;
    if (bp->main_tstate != NULL) {
        PyEval_RestoreThread(bp->main_tstate);
        bp->main_tstate = NULL;
    }
    for (int i = 0; i < BEDPY_MAX_INSTANCES; i++) {
        if (bp->insts[i] != NULL) {
            Py_XDECREF(bp->insts[i]->globals);
            free(bp->insts[i]);
            bp->insts[i] = NULL;
        }
    }
    Py_XDECREF(g_init_inst_fn);
    g_init_inst_fn = NULL;
    if (g_bp == bp) g_bp = NULL;
    if (Py_IsInitialized()) Py_Finalize();
    pthread_mutex_destroy(&bp->lock);
    free(bp);
}

void bedpy_set_stats_cb(bedpy_t *bp, bedpy_stats_cb cb, void *user_data) {
    if (bp == NULL) return;
    bp->stats_cb = cb;
    bp->stats_user = user_data;
}

/* ---------------- Multi-Instance Public API ---------------- */

uint32_t bedpy_inst_create(bedpy_t *bp, const char *name) {
    if (bp == NULL) return 0;
    PyGILState_STATE gs = PyGILState_Ensure();
    uint32_t id = create_inst_gil_held(bp, name);
    PyGILState_Release(gs);
    return id;
}

int bedpy_inst_close(bedpy_t *bp, uint32_t id) {
    if (bp == NULL || id == 0) return -1;
    PyGILState_STATE gs = PyGILState_Ensure();
    pthread_mutex_lock(&bp->lock);
    bedpy_inst_t *target = NULL;
    for (int i = 0; i < BEDPY_MAX_INSTANCES; i++) {
        if (bp->insts[i] != NULL && bp->insts[i]->id == id) {
            target = bp->insts[i];
            bp->insts[i] = NULL;
            break;
        }
    }
    pthread_mutex_unlock(&bp->lock);
    if (target != NULL) {
        Py_XDECREF(target->globals);
        free(target);
    }
    PyGILState_Release(gs);
    return (target != NULL) ? 0 : -1;
}

int bedpy_inst_rename(bedpy_t *bp, uint32_t id, const char *name) {
    if (bp == NULL || name == NULL || name[0] == '\0') return -1;
    pthread_mutex_lock(&bp->lock);
    bedpy_inst_t *it = find_inst_locked(bp, id);
    if (it != NULL) snprintf(it->name, sizeof(it->name), "%s", name);
    pthread_mutex_unlock(&bp->lock);
    return (it != NULL) ? 0 : -1;
}

int bedpy_inst_load_script(bedpy_t *bp, uint32_t id, const char *script,
                           const char *filename, char *errbuf, size_t errbuf_size) {
    if (bp == NULL || script == NULL) {
        if (errbuf && errbuf_size > 0) snprintf(errbuf, errbuf_size, "invalid argument");
        return -1;
    }

    PyGILState_STATE gs = PyGILState_Ensure();
    pthread_mutex_lock(&bp->lock);
    bedpy_inst_t *it = find_inst_locked(bp, id);
    if (it == NULL) {
        pthread_mutex_unlock(&bp->lock);
        PyGILState_Release(gs);
        if (errbuf && errbuf_size > 0) snprintf(errbuf, errbuf_size, "python instance not found");
        return -1;
    }
    uint32_t iid = it->id;
    snprintf(it->script, sizeof(it->script), "%s", script);
    snprintf(it->filename, sizeof(it->filename), "%s",
             (filename != NULL && filename[0] != '\0') ? filename : "script.py");
    bind_inst_nethat_gil(it);
    pthread_mutex_unlock(&bp->lock);

    PyObject *nh = PyDict_GetItemString(it->globals, "nethat");
    if (nh != NULL) {
        PyObject *r = PyObject_CallMethod(nh, "clear_hooks", NULL);
        Py_XDECREF(r);
        PyErr_Clear();
    }

    PyObject *code = Py_CompileString(script, it->filename, Py_file_input);
    if (code == NULL) {
        report_py_error(bp, iid, errbuf, errbuf_size);
        flush_py_streams();
        update_active_gil(it);
        PyGILState_Release(gs);
        return -1;
    }

    PyObject *res = PyEval_EvalCode(code, it->globals, it->globals);
    Py_DECREF(code);
    if (res == NULL) {
        report_py_error(bp, iid, errbuf, errbuf_size);
        flush_py_streams();
        update_active_gil(it);
        PyGILState_Release(gs);
        return -1;
    }
    Py_DECREF(res);

    flush_py_streams();
    update_active_gil(it);

    char msg[192];
    snprintf(msg, sizeof(msg), "Loaded '%s' (%s).",
             it->filename, it->active ? "hooks active" : "executed, no packet hooks registered");
    inst_console_push(bp, iid, "out", msg);

    PyGILState_Release(gs);
    return 0;
}

void bedpy_inst_stop(bedpy_t *bp, uint32_t id) {
    if (bp == NULL) return;
    PyGILState_STATE gs = PyGILState_Ensure();
    pthread_mutex_lock(&bp->lock);
    bedpy_inst_t *it = find_inst_locked(bp, id);
    if (it != NULL) {
        uint32_t iid = it->id;
        bind_inst_nethat_gil(it);
        PyObject *nh = PyDict_GetItemString(it->globals, "nethat");
        if (nh != NULL) {
            PyObject *r = PyObject_CallMethod(nh, "clear_hooks", NULL);
            Py_XDECREF(r);
            PyErr_Clear();
        }
        it->active = 0;
        pthread_mutex_unlock(&bp->lock);
        inst_console_push(bp, iid, "out", "Packet hooks cleared.");
    } else {
        pthread_mutex_unlock(&bp->lock);
    }
    PyGILState_Release(gs);
}

int bedpy_inst_eval(bedpy_t *bp, uint32_t id, const char *input,
                    char *errbuf, size_t errbuf_size) {
    if (bp == NULL || input == NULL || input[0] == '\0') {
        if (errbuf && errbuf_size > 0) snprintf(errbuf, errbuf_size, "empty command");
        return -1;
    }

    PyGILState_STATE gs = PyGILState_Ensure();
    pthread_mutex_lock(&bp->lock);
    bedpy_inst_t *it = find_inst_locked(bp, id);
    if (it == NULL) {
        pthread_mutex_unlock(&bp->lock);
        PyGILState_Release(gs);
        if (errbuf && errbuf_size > 0) snprintf(errbuf, errbuf_size, "python instance not found");
        return -1;
    }
    uint32_t iid = it->id;
    bind_inst_nethat_gil(it);
    pthread_mutex_unlock(&bp->lock);

    char echo[BEDPY_LINE_LEN];
    snprintf(echo, sizeof(echo), ">>> %s", input);
    inst_console_push(bp, iid, "in", echo);

    PyObject *code = Py_CompileString(input, "<console>", Py_eval_input);
    int is_expr = (code != NULL);
    if (!is_expr) {
        PyErr_Clear();
        code = Py_CompileString(input, "<console>", Py_single_input);
    }
    if (code == NULL) {
        report_py_error(bp, iid, errbuf, errbuf_size);
        flush_py_streams();
        PyGILState_Release(gs);
        return -1;
    }

    PyObject *res = PyEval_EvalCode(code, it->globals, it->globals);
    Py_DECREF(code);
    if (res == NULL) {
        report_py_error(bp, iid, errbuf, errbuf_size);
        flush_py_streams();
        PyGILState_Release(gs);
        return -1;
    }

    if (is_expr && res != Py_None) {
        PyObject *repr = PyObject_Repr(res);
        if (repr != NULL) {
            const char *c = PyUnicode_AsUTF8(repr);
            if (c != NULL) inst_console_push(bp, iid, "out", c);
            Py_DECREF(repr);
        }
    }
    Py_DECREF(res);

    flush_py_streams();
    update_active_gil(it);
    PyGILState_Release(gs);
    return 0;
}

void bedpy_inst_clear_console(bedpy_t *bp, uint32_t id) {
    if (bp == NULL) return;
    pthread_mutex_lock(&bp->lock);
    bedpy_inst_t *it = find_inst_locked(bp, id);
    if (it != NULL) it->console_count = 0;
    pthread_mutex_unlock(&bp->lock);
}

size_t bedpy_inst_read_console(bedpy_t *bp, uint32_t id, uint64_t since_seq,
                               bedpy_console_line_t *out_lines, size_t max_out) {
    if (bp == NULL || out_lines == NULL || max_out == 0) return 0;
    pthread_mutex_lock(&bp->lock);
    bedpy_inst_t *it = find_inst_locked(bp, id);
    size_t copied = 0;
    if (it != NULL && it->console_count > 0) {
        uint64_t newest = it->next_seq - 1;
        uint64_t oldest = (newest >= it->console_count) ? (newest - it->console_count + 1) : 1;
        uint64_t start = (since_seq + 1 > oldest) ? (since_seq + 1) : oldest;
        for (uint64_t seq = start; seq <= newest && copied < max_out; seq++) {
            size_t idx = (size_t)((seq - 1) % BEDPY_CONSOLE_MAX);
            out_lines[copied++] = it->console[idx];
        }
    }
    pthread_mutex_unlock(&bp->lock);
    return copied;
}

size_t bedpy_inst_list(bedpy_t *bp, bedpy_inst_info_t *out_infos, size_t max_out) {
    if (bp == NULL || out_infos == NULL || max_out == 0) return 0;
    pthread_mutex_lock(&bp->lock);
    size_t n = 0;
    for (int i = 0; i < BEDPY_MAX_INSTANCES && n < max_out; i++) {
        bedpy_inst_t *it = bp->insts[i];
        if (it == NULL || !it->in_use) continue;
        out_infos[n].id = it->id;
        snprintf(out_infos[n].name, sizeof(out_infos[n].name), "%s", it->name);
        snprintf(out_infos[n].filename, sizeof(out_infos[n].filename), "%s", it->filename);
        out_infos[n].active = it->active;
        out_infos[n].next_seq = it->next_seq;
        n++;
    }
    pthread_mutex_unlock(&bp->lock);
    return n;
}

int bedpy_inst_get_info(bedpy_t *bp, uint32_t id, bedpy_inst_info_t *out_info) {
    if (bp == NULL || out_info == NULL) return -1;
    pthread_mutex_lock(&bp->lock);
    bedpy_inst_t *it = find_inst_locked(bp, id);
    if (it != NULL) {
        out_info->id = it->id;
        snprintf(out_info->name, sizeof(out_info->name), "%s", it->name);
        snprintf(out_info->filename, sizeof(out_info->filename), "%s", it->filename);
        out_info->active = it->active;
        out_info->next_seq = it->next_seq;
    }
    pthread_mutex_unlock(&bp->lock);
    return (it != NULL) ? 0 : -1;
}

int bedpy_inst_get_script(bedpy_t *bp, uint32_t id, char *out, size_t out_size) {
    if (bp == NULL || out == NULL || out_size == 0) return -1;
    pthread_mutex_lock(&bp->lock);
    bedpy_inst_t *it = find_inst_locked(bp, id);
    if (it != NULL) snprintf(out, out_size, "%s", it->script);
    else out[0] = '\0';
    pthread_mutex_unlock(&bp->lock);
    return (it != NULL) ? 0 : -1;
}

/* ---------------- Dispatch to ALL Active Instances ---------------- */

static void dict_set_steal(PyObject *d, const char *key, PyObject *val) {
    if (val != NULL) {
        PyDict_SetItemString(d, key, val);
        Py_DECREF(val);
    }
}

void bedpy_dispatch(bedpy_t *bp, const bedpy_packet_t *pkt) {
    if (bp == NULL || pkt == NULL) return;

    int any_active = 0;
    pthread_mutex_lock(&bp->lock);
    for (int i = 0; i < BEDPY_MAX_INSTANCES; i++) {
        if (bp->insts[i] != NULL && bp->insts[i]->in_use && bp->insts[i]->active) {
            any_active = 1;
            break;
        }
    }
    pthread_mutex_unlock(&bp->lock);
    if (!any_active) return;

    PyGILState_STATE gs = PyGILState_Ensure();

    PyObject *d = PyDict_New();
    dict_set_steal(d, "id", PyLong_FromUnsignedLongLong(pkt->seq_id));
    dict_set_steal(d, "bedcode_id", PyLong_FromUnsignedLong(pkt->bedcode_id));
    dict_set_steal(d, "ts_us", PyLong_FromUnsignedLongLong(pkt->ts_us));
    dict_set_steal(d, "length", PyLong_FromUnsignedLong(pkt->length));
    PyDict_SetItemString(d, "truncated", pkt->truncated ? Py_True : Py_False);
    dict_set_steal(d, "protocol", PyUnicode_FromString(pkt->protocol ? pkt->protocol : "UNKNOWN"));
    dict_set_steal(d, "summary", PyUnicode_FromString(pkt->summary ? pkt->summary : ""));

    PyObject *ids = PyList_New((Py_ssize_t)pkt->bedcode_id_count);
    for (size_t i = 0; i < pkt->bedcode_id_count; i++) {
        PyList_SetItem(ids, (Py_ssize_t)i, PyLong_FromUnsignedLong(pkt->bedcode_ids[i]));
    }
    dict_set_steal(d, "bedcode_ids", ids);

    PyObject *fields = PyDict_New();
    for (size_t i = 0; i < pkt->field_count; i++) {
        PyObject *k = PyUnicode_FromString(pkt->fields[i].key);
        PyObject *v = PyUnicode_FromString(pkt->fields[i].value);
        PyDict_SetItem(fields, k, v);
        Py_DECREF(k);
        Py_DECREF(v);
    }
    dict_set_steal(d, "fields", fields);

    if (pkt->raw != NULL && pkt->raw_len > 0) {
        dict_set_steal(d, "bytes", PyBytes_FromStringAndSize((const char *)pkt->raw, (Py_ssize_t)pkt->raw_len));
        size_t n = (pkt->raw_len < 512) ? pkt->raw_len : 512;
        char hex[1025];
        for (size_t i = 0; i < n; i++) snprintf(hex + i * 2, 3, "%02x", pkt->raw[i]);
        hex[n * 2] = '\0';
        dict_set_steal(d, "hex", PyUnicode_FromString(hex));
    } else {
        dict_set_steal(d, "bytes", PyBytes_FromStringAndSize("", 0));
        dict_set_steal(d, "hex", PyUnicode_FromString(""));
    }

    PyObject *tree_obj = Py_None;
    Py_INCREF(Py_None);
    if (pkt->bedins_json != NULL) {
        PyObject *json_mod = PyImport_ImportModule("json");
        if (json_mod != NULL) {
            PyObject *parsed = PyObject_CallMethod(json_mod, "loads", "s", pkt->bedins_json);
            if (parsed != NULL) {
                Py_DECREF(tree_obj);
                tree_obj = parsed;
            } else {
                PyErr_Clear();
            }
            Py_DECREF(json_mod);
        }
    }
    dict_set_steal(d, "tree", tree_obj);

    for (int i = 0; i < BEDPY_MAX_INSTANCES; i++) {
        pthread_mutex_lock(&bp->lock);
        bedpy_inst_t *it = bp->insts[i];
        int run = (it != NULL && it->in_use && it->active);
        if (run) bind_inst_nethat_gil(it);
        pthread_mutex_unlock(&bp->lock);
        if (!run) continue;

        PyObject *nh = PyDict_GetItemString(it->globals, "nethat");
        if (nh == NULL) continue;
        PyObject *res = PyObject_CallMethod(nh, "_dispatch", "O", d);
        if (res == NULL) report_py_error(bp, it->id, NULL, 0);
        else Py_DECREF(res);
        flush_py_streams();
    }

    Py_DECREF(d);
    PyGILState_Release(gs);
}

/* ---------------- Backwards-Compatible Single-Instance API ---------------- */

int bedpy_load_script(bedpy_t *bp, const char *script, const char *filename,
                      char *errbuf, size_t errbuf_size) {
    return bedpy_inst_load_script(bp, 0, script, filename, errbuf, errbuf_size);
}

void bedpy_stop(bedpy_t *bp) {
    bedpy_inst_stop(bp, 0);
}

int bedpy_eval(bedpy_t *bp, const char *input, char *errbuf, size_t errbuf_size) {
    return bedpy_inst_eval(bp, 0, input, errbuf, errbuf_size);
}

void bedpy_clear_console(bedpy_t *bp) {
    bedpy_inst_clear_console(bp, 0);
}

size_t bedpy_read_console(bedpy_t *bp, uint64_t since_seq,
                          bedpy_console_line_t *out_lines, size_t max_out) {
    return bedpy_inst_read_console(bp, 0, since_seq, out_lines, max_out);
}

int bedpy_is_active(bedpy_t *bp) {
    bedpy_inst_info_t info;
    return (bedpy_inst_get_info(bp, 0, &info) == 0) ? info.active : 0;
}

void bedpy_get_script(bedpy_t *bp, char *out, size_t out_size) {
    bedpy_inst_get_script(bp, 0, out, out_size);
}

void bedpy_get_filename(bedpy_t *bp, char *out, size_t out_size) {
    bedpy_inst_info_t info;
    if (bedpy_inst_get_info(bp, 0, &info) == 0) snprintf(out, out_size, "%s", info.filename);
    else if (out && out_size > 0) out[0] = '\0';
}
