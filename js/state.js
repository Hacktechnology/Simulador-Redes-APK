/* ==========================================================================
   state.js - Central state, device models, IP/subnet helpers, Undo/Redo
   ========================================================================== */

(function (global) {
  'use strict';

  const AppState = {
    nodes: [],        // Array of Konva.Group nodes
    connections: [],  // Array of { id, nodeA, nodeB, portA, portB, cableType, line, labelA, labelB, ledA, ledB }
    notes: [],        // Array of Konva.Group note objects { id, x, y, text, color }
    deviceCount: 0,
    noteCount: 0,
    connCount: 0,
    currentMode: 'move', // 'move' | 'connect' | 'delete'
    selectedNodeA: null,
    activeConfigGroup: null,
    activeNoteGroup: null,
    pendingCable: null,
    undoStack: [],
    redoStack: [],
    maxHistory: 40,
    isRestoring: false,
    autosaveTimer: null,
    cliHistoryIdx: -1,
    cliDraft: ''
  };

  /* -------------------- IP / Mask / MAC Helpers -------------------- */

  function isValidIPv4(ip) {
    if (typeof ip !== 'string') return false;
    const trimmed = ip.trim();
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(trimmed)) return false;
    const parts = trimmed.split('.').map(Number);
    return parts.every(p => p >= 0 && p <= 255);
  }

  function ipToInt(ip) {
    if (!isValidIPv4(ip)) return null;
    const p = ip.trim().split('.').map(Number);
    return (((p[0] << 24) >>> 0) + ((p[1] << 16) >>> 0) + ((p[2] << 8) >>> 0) + (p[3] >>> 0)) >>> 0;
  }

  function intToIp(num) {
    const n = num >>> 0;
    return [
      (n >>> 24) & 255,
      (n >>> 16) & 255,
      (n >>> 8) & 255,
      n & 255
    ].join('.');
  }

  function isValidMask(mask) {
    const n = ipToInt(mask);
    if (n === null) return false;
    if (n === 0) return true;
    const inv = (~n) >>> 0;
    // Valid subnet mask has contiguous 1s followed by contiguous 0s: inv + 1 is a power of 2
    return ((inv & (inv + 1)) === 0);
  }

  function maskToPrefix(mask) {
    const n = ipToInt(mask);
    if (n === null) return 24;
    let bits = 0;
    let v = n;
    while (v !== 0) {
      bits += v & 1;
      v >>>= 1;
    }
    return bits;
  }

  function sameSubnet(ip1, ip2, mask) {
    const a = ipToInt(ip1);
    const b = ipToInt(ip2);
    const m = ipToInt(mask);
    if (a === null || b === null || m === null) return false;
    return ((a & m) >>> 0) === ((b & m) >>> 0);
  }

  function networkAddress(ip, mask) {
    const a = ipToInt(ip);
    const m = ipToInt(mask);
    if (a === null || m === null) return '';
    return intToIp((a & m) >>> 0);
  }

  function generateMac(prefix) {
    const hex = () => Math.floor(Math.random() * 256).toString(16).toUpperCase().padStart(2, '0');
    const p = prefix || '0050';
    return `${p}.${hex()}${hex()}.${hex()}${hex()}`;
  }

  /* -------------------- Device Factory -------------------- */

  function getBannerForType(type) {
    if (type === 'Router') {
      return [
        'Cisco IOS Software, C2900 Software (C2900-UNIVERSALK9-M), Version 15.1(4)M4',
        'Technical Support: http://www.cisco.com/techsupport',
        'Press RETURN to get started. (Escribe ? para ver comandos)'
      ].join('\n');
    }
    if (type === 'Switch') {
      return [
        'Cisco IOS Software, C2960 Software (C2960-LANBASEK9-M), Version 15.0(2)SE',
        'Copyright (c) 1986-2012 by Cisco Systems, Inc.',
        'Press RETURN to get started. (Escribe ? para ver comandos)'
      ].join('\n');
    }
    if (type === 'Servidor') {
      return 'Server OS v2.4 - Terminal de Red\nEscribe "help" para ver los comandos disponibles.';
    }
    return 'Packet PC Terminal v1.0\nEscribe "help" para ver los comandos disponibles.';
  }

  function createDefaultInterfaces(type, ip, mask) {
    const useMask = mask || '255.255.255.0';
    if (type === 'Router') {
      return {
        'Gig0/0': { ip: ip || '', mask: ip ? useMask : '', status: 'up', mode: 'routed', vlan: null, description: '' },
        'Gig0/1': { ip: '', mask: '', status: 'up', mode: 'routed', vlan: null, description: '' },
        'Gig0/2': { ip: '', mask: '', status: 'up', mode: 'routed', vlan: null, description: '' },
        'Se0/0/0': { ip: '', mask: '', status: 'up', mode: 'routed', vlan: null, description: '' }
      };
    }
    if (type === 'Switch') {
      return {
        'Fa0/1': { ip: '', mask: '', status: 'up', mode: 'access', vlan: 1, allowedVlans: 'all', description: '' },
        'Fa0/2': { ip: '', mask: '', status: 'up', mode: 'access', vlan: 1, allowedVlans: 'all', description: '' },
        'Fa0/3': { ip: '', mask: '', status: 'up', mode: 'access', vlan: 1, allowedVlans: 'all', description: '' },
        'Fa0/4': { ip: '', mask: '', status: 'up', mode: 'access', vlan: 1, allowedVlans: 'all', description: '' },
        'Fa0/5': { ip: '', mask: '', status: 'up', mode: 'access', vlan: 1, allowedVlans: 'all', description: '' },
        'Fa0/6': { ip: '', mask: '', status: 'up', mode: 'access', vlan: 1, allowedVlans: 'all', description: '' },
        'Fa0/24': { ip: '', mask: '', status: 'up', mode: 'access', vlan: 1, allowedVlans: 'all', description: '' },
        'Gig0/1': { ip: '', mask: '', status: 'up', mode: 'access', vlan: 1, allowedVlans: 'all', description: '' },
        'Vlan1': { ip: ip || '', mask: ip ? useMask : '255.255.255.0', status: 'up', mode: 'svi', vlan: 1, isSvi: true, description: 'SVI Management' }
      };
    }
    // PC or Servidor
    return {
      'Eth0': { ip: ip || '', mask: ip ? useMask : '', status: 'up', mode: 'host', vlan: 1, description: 'Ethernet' }
    };
  }

  function createNetConfig(type, name, overrides) {
    const o = overrides || {};
    const ip = o.ip || '';
    const mask = o.mask || '255.255.255.0';
    const base = {
      type: type,
      name: name,
      hostname: o.hostname || name,
      ip: ip,
      mask: mask,
      gw: o.gw || '',
      dns: o.dns || '',
      mac: o.mac || generateMac(type === 'Router' ? '00D0' : type === 'Switch' ? '0050' : '00E0'),
      cliMode: (type === 'Router' || type === 'Switch') ? 'user' : 'host',
      selectedInt: '',
      selectedVlan: null,
      interfaces: o.interfaces ? deepClone(o.interfaces) : createDefaultInterfaces(type, ip, mask),
      vlans: o.vlans ? deepClone(o.vlans) : { 1: 'default' },
      staticRoutes: o.staticRoutes ? deepClone(o.staticRoutes) : [],
      macTable: o.macTable ? deepClone(o.macTable) : {},
      dhcpEnabled: Boolean(o.dhcpEnabled),
      dhcpPoolStart: o.dhcpPoolStart || '192.168.1.100',
      dhcpPoolEnd: o.dhcpPoolEnd || '192.168.1.200',
      dhcpMask: o.dhcpMask || '255.255.255.0',
      dhcpGateway: o.dhcpGateway || '',
      dhcpDns: o.dhcpDns || '',
      dhcpLeases: o.dhcpLeases ? deepClone(o.dhcpLeases) : {},
      dnsEnabled: Boolean(o.dnsEnabled),
      dnsRecords: o.dnsRecords ? deepClone(o.dnsRecords) : {},
      cliHistory: Array.isArray(o.cliHistory) ? o.cliHistory.slice(-100) : [],
      cliBuffer: typeof o.cliBuffer === 'string' ? o.cliBuffer : getBannerForType(type)
    };
    return base;
  }

  function normalizeLoadedConfig(raw) {
    const type = ['Router', 'Switch', 'PC', 'Servidor'].includes(raw.type) ? raw.type : 'PC';
    const name = raw.hostname || raw.name || type;
    const cfg = createNetConfig(type, name, raw);
    // Ensure older v1 JSON files have full interface fields
    const defaults = createDefaultInterfaces(type, cfg.ip, cfg.mask);
    Object.keys(defaults).forEach(k => {
      if (!cfg.interfaces[k]) {
        cfg.interfaces[k] = defaults[k];
      } else {
        cfg.interfaces[k] = Object.assign({}, defaults[k], cfg.interfaces[k]);
      }
    });
    if (type === 'Switch' && cfg.ip && cfg.interfaces.Vlan1 && !cfg.interfaces.Vlan1.ip) {
      cfg.interfaces.Vlan1.ip = cfg.ip;
      cfg.interfaces.Vlan1.mask = cfg.mask || '255.255.255.0';
    }
    if ((type === 'PC' || type === 'Servidor') && cfg.interfaces.Eth0) {
      cfg.interfaces.Eth0.ip = cfg.ip || cfg.interfaces.Eth0.ip || '';
      cfg.interfaces.Eth0.mask = cfg.mask || cfg.interfaces.Eth0.mask || '255.255.255.0';
    }
    return cfg;
  }

  function getPrimaryIp(config) {
    if (!config) return '';
    if (config.type === 'Router') {
      const names = Object.keys(config.interfaces || {});
      for (let i = 0; i < names.length; i++) {
        const iface = config.interfaces[names[i]];
        if (iface && iface.ip) return iface.ip;
      }
      return config.ip || '';
    }
    if (config.type === 'Switch') {
      return (config.interfaces && config.interfaces.Vlan1 && config.interfaces.Vlan1.ip) || config.ip || '';
    }
    return config.ip || (config.interfaces && config.interfaces.Eth0 && config.interfaces.Eth0.ip) || '';
  }

  function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  /* -------------------- Node / Connection Lookups -------------------- */

  function findNodeById(id) {
    return AppState.nodes.find(n => n.id() === id) || null;
  }

  function getFreePorts(nodeGroup, cableType) {
    const conf = nodeGroup.attrs.netConfig;
    const used = new Set();
    AppState.connections.forEach(c => {
      if (c.nodeA === nodeGroup) used.add(c.portA);
      if (c.nodeB === nodeGroup) used.add(c.portB);
    });
    return Object.keys(conf.interfaces).filter(p => {
      if (p === 'Vlan1') return false;
      if (used.has(p)) return false;
      if (cableType === 'serial' && !p.startsWith('Se')) return false;
      return true;
    });
  }

  function getAllCablePorts(nodeGroup) {
    const conf = nodeGroup.attrs.netConfig;
    return Object.keys(conf.interfaces).filter(p => p !== 'Vlan1');
  }

  function isPortUsed(nodeGroup, portName) {
    return AppState.connections.some(c =>
      (c.nodeA === nodeGroup && c.portA === portName) ||
      (c.nodeB === nodeGroup && c.portB === portName)
    );
  }

  function inferCableType(nodeA, portA, nodeB, portB) {
    if ((portA && portA.startsWith('Se')) && (portB && portB.startsWith('Se'))) return 'serial';
    const tA = nodeA.attrs.netConfig.type;
    const tB = nodeB.attrs.netConfig.type;
    const groupA = (tA === 'PC' || tA === 'Servidor' || tA === 'Router') ? 'hostlike' : 'switch';
    const groupB = (tB === 'PC' || tB === 'Servidor' || tB === 'Router') ? 'hostlike' : 'switch';
    return groupA === groupB ? 'crossover' : 'straight';
  }

  function normalizeInterfaceName(conf, input) {
    if (!input) return null;
    const clean = input.trim().toLowerCase().replace(/\s+/g, '');
    const names = Object.keys(conf.interfaces);
    // Exact case-insensitive
    const exact = names.find(n => n.toLowerCase() === clean);
    if (exact) return exact;
    // Cisco abbreviations
    const expanded = clean
      .replace(/^fastethernet/, 'fa')
      .replace(/^gigabitethernet/, 'gig')
      .replace(/^gi/, 'gig')
      .replace(/^serial/, 'se')
      .replace(/^ethernet/, 'eth')
      .replace(/^vlan/, 'vlan');
    for (let i = 0; i < names.length; i++) {
      const nl = names[i].toLowerCase();
      if (nl === expanded) return names[i];
      if (expanded.startsWith('gig') && nl.startsWith('gig') && expanded.slice(3) === nl.slice(3)) return names[i];
      if (expanded.startsWith('fa') && nl.startsWith('fa') && expanded.slice(2) === nl.slice(2)) return names[i];
      if (expanded.startsWith('se') && nl.startsWith('se') && expanded.slice(2) === nl.slice(2)) return names[i];
      if (expanded.startsWith('vlan') && nl.startsWith('vlan') && expanded.slice(4) === nl.slice(4)) return names[i];
    }
    return null;
  }

  /* -------------------- Safe Logging & Toasts -------------------- */

  function log(msg, level) {
    const c = document.getElementById('console-log');
    if (!c) return;
    const entry = document.createElement('div');
    entry.className = 'log-entry ' + (level || 'info');

    const now = new Date();
    const timeStr = now.toTimeString().slice(0, 8);
    const t = document.createElement('span');
    t.className = 'log-time';
    t.textContent = `[${timeStr}]`;

    const m = document.createElement('span');
    m.className = 'log-msg';
    m.textContent = String(msg);

    entry.appendChild(t);
    entry.appendChild(m);
    c.appendChild(entry);

    // Keep log capped to avoid memory bloat
    while (c.childElementCount > 250) {
      c.removeChild(c.firstElementChild);
    }
    c.scrollTop = c.scrollHeight;
  }

  function showToast(msg, level, durationMs) {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const toast = document.createElement('div');
    toast.className = 'toast ' + (level || 'info');
    toast.textContent = String(msg);
    container.appendChild(toast);
    const ms = durationMs || 2800;
    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateX(12px)';
      toast.style.transition = 'opacity 180ms ease, transform 180ms ease';
      setTimeout(() => toast.remove(), 200);
    }, ms);
  }

  /* -------------------- Undo / Redo Snapshot Helpers -------------------- */

  function serializeState() {
    const stage = global.NetCanvas && global.NetCanvas.getStage ? global.NetCanvas.getStage() : null;
    return {
      version: 2,
      deviceCount: AppState.deviceCount,
      noteCount: AppState.noteCount,
      connCount: AppState.connCount,
      viewport: stage ? {
        x: Math.round(stage.x()),
        y: Math.round(stage.y()),
        scale: Number(stage.scaleX().toFixed(3))
      } : { x: 0, y: 0, scale: 1 },
      nodes: AppState.nodes.map(n => ({
        id: n.id(),
        x: Math.round(n.x()),
        y: Math.round(n.y()),
        config: deepClone(n.attrs.netConfig)
      })),
      connections: AppState.connections.map(c => ({
        id: c.id,
        nodeAId: c.nodeA.id(),
        nodeBId: c.nodeB.id(),
        portA: c.portA,
        portB: c.portB,
        cableType: c.cableType
      })),
      notes: AppState.notes.map(n => ({
        id: n.id(),
        x: Math.round(n.x()),
        y: Math.round(n.y()),
        text: n.attrs.noteText || '',
        color: n.attrs.noteColor || '#fde68a'
      }))
    };
  }

  function pushHistory() {
    if (AppState.isRestoring) return;
    const snap = JSON.stringify(serializeState());
    if (AppState.undoStack.length > 0 && AppState.undoStack[AppState.undoStack.length - 1] === snap) {
      return;
    }
    AppState.undoStack.push(snap);
    if (AppState.undoStack.length > AppState.maxHistory) {
      AppState.undoStack.shift();
    }
    AppState.redoStack = [];
    updateHistoryButtons();
    if (global.NetStorage && global.NetStorage.scheduleAutosave) {
      global.NetStorage.scheduleAutosave();
    }
  }

  function undo() {
    if (AppState.undoStack.length <= 1) return;
    const current = AppState.undoStack.pop();
    AppState.redoStack.push(current);
    const prev = JSON.parse(AppState.undoStack[AppState.undoStack.length - 1]);
    AppState.isRestoring = true;
    global.NetStorage.applyProjectData(prev, { silent: true, fit: false });
    AppState.isRestoring = false;
    updateHistoryButtons();
    if (global.NetStorage && global.NetStorage.scheduleAutosave) {
      global.NetStorage.scheduleAutosave();
    }
    showToast('Acción deshecha', 'info', 1400);
  }

  function redo() {
    if (AppState.redoStack.length === 0) return;
    const nextStr = AppState.redoStack.pop();
    AppState.undoStack.push(nextStr);
    const next = JSON.parse(nextStr);
    AppState.isRestoring = true;
    global.NetStorage.applyProjectData(next, { silent: true, fit: false });
    AppState.isRestoring = false;
    updateHistoryButtons();
    if (global.NetStorage && global.NetStorage.scheduleAutosave) {
      global.NetStorage.scheduleAutosave();
    }
    showToast('Acción rehecha', 'info', 1400);
  }

  function updateHistoryButtons() {
    const u = document.getElementById('btn-undo');
    const r = document.getElementById('btn-redo');
    if (u) u.disabled = AppState.undoStack.length <= 1;
    if (r) r.disabled = AppState.redoStack.length === 0;
  }

  global.NetState = {
    state: AppState,
    isValidIPv4,
    ipToInt,
    intToIp,
    isValidMask,
    maskToPrefix,
    sameSubnet,
    networkAddress,
    generateMac,
    getBannerForType,
    createDefaultInterfaces,
    createNetConfig,
    normalizeLoadedConfig,
    getPrimaryIp,
    deepClone,
    findNodeById,
    getFreePorts,
    getAllCablePorts,
    isPortUsed,
    inferCableType,
    normalizeInterfaceName,
    log,
    showToast,
    serializeState,
    pushHistory,
    undo,
    redo,
    updateHistoryButtons
  };
})(window);
