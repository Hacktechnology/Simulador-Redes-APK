/* ==========================================================================
   storage.js - Project JSON v2 save/load, localStorage autosave, PNG & templates
   ========================================================================== */

(function (global) {
  'use strict';

  const AUTOSAVE_KEY = 'simulador_redes_pro_autosave_v2';

  function setAutosaveStatus(label, color) {
    const el = document.getElementById('autosave-text');
    const dot = document.querySelector('.autosave-dot');
    if (el) el.textContent = label;
    if (dot && color) dot.style.background = color;
  }

  function scheduleAutosave() {
    const { state } = global.NetState;
    if (state.autosaveTimer) clearTimeout(state.autosaveTimer);
    setAutosaveStatus('Guardando...', '#f59e0b');
    state.autosaveTimer = setTimeout(() => {
      try {
        const data = global.NetState.serializeState();
        localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(data));
        setAutosaveStatus('Guardado', '#22c55e');
      } catch (err) {
        setAutosaveStatus('Sin storage', '#ef4444');
      }
    }, 450);
  }

  function loadAutosave() {
    try {
      const raw = localStorage.getItem(AUTOSAVE_KEY);
      if (!raw) return false;
      const data = JSON.parse(raw);
      if (!data || (!Array.isArray(data) && !Array.isArray(data.nodes))) return false;
      const hasNodes = Array.isArray(data) ? data.length > 0 : data.nodes.length > 0;
      if (!hasNodes) return false;
      applyProjectData(data, { silent: true, fit: true });
      setAutosaveStatus('Restaurado', '#22c55e');
      return true;
    } catch (err) {
      return false;
    }
  }

  function clearWorkspace(skipHistory) {
    const { state } = global.NetState;
    global.NetCanvas.clearAll();
    state.deviceCount = 0;
    state.noteCount = 0;
    state.connCount = 0;
    state.selectedNodeA = null;
    state.activeConfigGroup = null;
    state.activeNoteGroup = null;
    if (!skipHistory) {
      global.NetState.pushHistory();
      global.NetState.log('Lienzo limpiado.', 'sys');
    }
    global.NetCanvas.updateEmptyState();
  }

  function applyProjectData(rawData, opts) {
    const options = opts || {};
    const { state, normalizeLoadedConfig, log, showToast } = global.NetState;
    const canvas = global.NetCanvas;

    let nodesData = [];
    let connsData = [];
    let notesData = [];
    let viewport = null;

    if (Array.isArray(rawData)) {
      // Backwards compatibility with v1 JSON files (array of { x, y, config })
      nodesData = rawData;
    } else if (rawData && typeof rawData === 'object') {
      nodesData = Array.isArray(rawData.nodes) ? rawData.nodes : [];
      connsData = Array.isArray(rawData.connections) ? rawData.connections : [];
      notesData = Array.isArray(rawData.notes) ? rawData.notes : [];
      viewport = rawData.viewport || null;
    } else {
      throw new Error('Formato de proyecto no válido.');
    }

    const prevRestoring = state.isRestoring;
    state.isRestoring = true;

    canvas.clearAll();
    state.deviceCount = 0;
    state.noteCount = 0;
    state.connCount = 0;
    state.selectedNodeA = null;

    const idMap = {};

    nodesData.forEach((d, idx) => {
      if (!d || !d.config) return;
      const cfg = normalizeLoadedConfig(d.config);
      const id = d.id || `node_legacy_${idx + 1}`;
      const group = canvas.addDevice(cfg.type, {
        id: id,
        x: typeof d.x === 'number' ? d.x : 80 + idx * 90,
        y: typeof d.y === 'number' ? d.y : 120,
        config: cfg,
        skipHistory: true
      });
      idMap[id] = group;
      const numMatch = (cfg.hostname || '').match(/(\d+)$/);
      if (numMatch) state.deviceCount = Math.max(state.deviceCount, Number(numMatch[1]));
    });
    if (rawData.deviceCount && rawData.deviceCount > state.deviceCount) {
      state.deviceCount = rawData.deviceCount;
    } else if (state.deviceCount < nodesData.length) {
      state.deviceCount = nodesData.length;
    }

    connsData.forEach((c, idx) => {
      const nodeA = idMap[c.nodeAId];
      const nodeB = idMap[c.nodeBId];
      if (!nodeA || !nodeB) return;
      canvas.createCable(nodeA, nodeB, {
        id: c.id || `conn_loaded_${idx + 1}`,
        portA: c.portA,
        portB: c.portB,
        cableType: c.cableType,
        skipHistory: true,
        silent: true
      });
    });
    if (rawData.connCount && rawData.connCount > state.connCount) {
      state.connCount = rawData.connCount;
    }

    notesData.forEach((n, idx) => {
      if (!n || typeof n.text !== 'string') return;
      canvas.addNoteObject({
        id: n.id || `note_loaded_${idx + 1}`,
        x: typeof n.x === 'number' ? n.x : 100,
        y: typeof n.y === 'number' ? n.y : 100,
        text: n.text,
        color: n.color || '#fde68a',
        skipHistory: true
      });
    });
    if (rawData.noteCount && rawData.noteCount > state.noteCount) {
      state.noteCount = rawData.noteCount;
    }

    canvas.refreshAllVisuals();
    canvas.updateEmptyState();

    if (viewport && !options.fit) {
      canvas.setViewport(viewport.x || 0, viewport.y || 0, viewport.scale || 1);
    } else if (options.fit && nodesData.length > 0) {
      canvas.fitToContent();
    }

    state.isRestoring = prevRestoring;

    if (!options.silent) {
      log(`Proyecto cargado: ${nodesData.length} equipos, ${connsData.length} cables, ${notesData.length} notas.`, 'ok');
      showToast('Proyecto cargado correctamente', 'ok');
    }
  }

  function saveProject() {
    try {
      const projectData = global.NetState.serializeState();
      const blob = new Blob([JSON.stringify(projectData, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      const stamp = new Date().toISOString().slice(0, 10);
      link.download = `topologia_red_${stamp}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      global.NetState.log(`Red guardada (${projectData.nodes.length} equipos, ${projectData.connections.length} cables).`, 'ok');
      global.NetState.showToast('Archivo JSON descargado', 'ok');
    } catch (err) {
      global.NetState.log('Error al guardar el proyecto: ' + err.message, 'error');
      global.NetState.showToast('Error al guardar', 'error');
    }
  }

  function loadProject(event) {
    const input = event.target;
    const file = input && input.files ? input.files[0] : null;
    if (!file) return;

    const reader = new FileReader();
    reader.onload = function (e) {
      try {
        const data = JSON.parse(e.target.result);
        applyProjectData(data, { fit: true });
        global.NetState.pushHistory();
      } catch (err) {
        global.NetState.log('Archivo JSON inválido: ' + err.message, 'error');
        global.NetState.showToast('El archivo no es un JSON válido', 'error');
      } finally {
        // Allow re-uploading the exact same file
        input.value = '';
      }
    };
    reader.onerror = function () {
      global.NetState.showToast('No se pudo leer el archivo', 'error');
      input.value = '';
    };
    reader.readAsText(file);
  }

  function exportPNG() {
    try {
      const stage = global.NetCanvas.getStage();
      if (!stage) return;
      const dataURL = stage.toDataURL({
        pixelRatio: 2,
        mimeType: 'image/png'
      });
      const link = document.createElement('a');
      link.download = 'topologia_red.png';
      link.href = dataURL;
      document.body.appendChild(link);
      link.click();
      link.remove();
      global.NetState.log('Captura PNG exportada.', 'ok');
      global.NetState.showToast('Captura PNG descargada', 'ok');
    } catch (err) {
      global.NetState.log('Error al exportar PNG: ' + err.message, 'error');
      global.NetState.showToast('Error al exportar PNG', 'error');
    }
  }

  /* -------------------- Built-in Topology Templates -------------------- */

  const TEMPLATES = [
    {
      id: 'lan-dhcp-dns',
      title: 'LAN Básica + DHCP + DNS',
      description: '1 Switch Cisco, 1 Servidor (DHCP + DNS) y 2 PCs listas para hacer ping, nslookup y renovar IP.',
      data: {
        version: 2,
        nodes: [
          {
            id: 'tpl_sw1', x: 300, y: 120,
            config: {
              type: 'Switch', hostname: 'SW_CORE', name: 'SW_CORE', ip: '192.168.1.2', mask: '255.255.255.0', gw: '192.168.1.1'
            }
          },
          {
            id: 'tpl_srv1', x: 520, y: 120,
            config: {
              type: 'Servidor', hostname: 'SRV_RED', name: 'SRV_RED',
              ip: '192.168.1.10', mask: '255.255.255.0', gw: '192.168.1.1', dns: '192.168.1.10',
              dhcpEnabled: true, dhcpPoolStart: '192.168.1.100', dhcpPoolEnd: '192.168.1.150',
              dhcpMask: '255.255.255.0', dhcpGateway: '192.168.1.1', dhcpDns: '192.168.1.10',
              dnsEnabled: true, dnsRecords: { 'cisco.local': '192.168.1.10', 'lab.local': '192.168.1.100' }
            }
          },
          {
            id: 'tpl_pc1', x: 160, y: 290,
            config: {
              type: 'PC', hostname: 'PC_ADMIN', name: 'PC_ADMIN',
              ip: '192.168.1.100', mask: '255.255.255.0', gw: '192.168.1.1', dns: '192.168.1.10'
            }
          },
          {
            id: 'tpl_pc2', x: 420, y: 290,
            config: {
              type: 'PC', hostname: 'PC_CLIENT', name: 'PC_CLIENT',
              ip: '', mask: '255.255.255.0', gw: '', dns: ''
            }
          }
        ],
        connections: [
          { id: 'tpl_c1', nodeAId: 'tpl_sw1', nodeBId: 'tpl_srv1', portA: 'Fa0/24', portB: 'Eth0', cableType: 'straight' },
          { id: 'tpl_c2', nodeAId: 'tpl_sw1', nodeBId: 'tpl_pc1', portA: 'Fa0/1', portB: 'Eth0', cableType: 'straight' },
          { id: 'tpl_c3', nodeAId: 'tpl_sw1', nodeBId: 'tpl_pc2', portA: 'Fa0/2', portB: 'Eth0', cableType: 'straight' }
        ],
        notes: [
          { id: 'tpl_n1', x: 140, y: 48, text: 'LAN 192.168.1.0/24 · PC_CLIENT lista para pedir DHCP', color: '#fde68a' },
          { id: 'tpl_n2', x: 465, y: 222, text: 'DNS: cisco.local → 192.168.1.10', color: '#bae6fd' }
        ]
      }
    },
    {
      id: 'two-subnets',
      title: 'Dos Subredes Enrutadas',
      description: '1 Router conectando Red A (192.168.10.0/24) y Red B (192.168.20.0/24) con Switches y PCs. Prueba ping y traceroute.',
      data: {
        version: 2,
        nodes: [
          {
            id: 'ts_r1', x: 340, y: 90,
            config: {
              type: 'Router', hostname: 'RTR_BORDE', name: 'RTR_BORDE',
              interfaces: {
                'Gig0/0': { ip: '192.168.10.1', mask: '255.255.255.0', status: 'up', mode: 'routed', description: 'LAN A' },
                'Gig0/1': { ip: '192.168.20.1', mask: '255.255.255.0', status: 'up', mode: 'routed', description: 'LAN B' },
                'Gig0/2': { ip: '', mask: '', status: 'up', mode: 'routed', description: '' },
                'Se0/0/0': { ip: '', mask: '', status: 'up', mode: 'routed', description: '' }
              }
            }
          },
          {
            id: 'ts_sw1', x: 170, y: 230,
            config: { type: 'Switch', hostname: 'SW_A', name: 'SW_A', ip: '192.168.10.2', mask: '255.255.255.0', gw: '192.168.10.1' }
          },
          {
            id: 'ts_sw2', x: 510, y: 230,
            config: { type: 'Switch', hostname: 'SW_B', name: 'SW_B', ip: '192.168.20.2', mask: '255.255.255.0', gw: '192.168.20.1' }
          },
          {
            id: 'ts_pc1', x: 170, y: 370,
            config: { type: 'PC', hostname: 'PC_A1', name: 'PC_A1', ip: '192.168.10.10', mask: '255.255.255.0', gw: '192.168.10.1', dns: '192.168.20.50' }
          },
          {
            id: 'ts_srv', x: 510, y: 370,
            config: {
              type: 'Servidor', hostname: 'SRV_B', name: 'SRV_B',
              ip: '192.168.20.50', mask: '255.255.255.0', gw: '192.168.20.1', dns: '192.168.20.50',
              dnsEnabled: true, dnsRecords: { 'portal.empresa.com': '192.168.20.50' }
            }
          }
        ],
        connections: [
          { id: 'ts_c1', nodeAId: 'ts_r1', nodeBId: 'ts_sw1', portA: 'Gig0/0', portB: 'Gig0/1', cableType: 'straight' },
          { id: 'ts_c2', nodeAId: 'ts_r1', nodeBId: 'ts_sw2', portA: 'Gig0/1', portB: 'Gig0/1', cableType: 'straight' },
          { id: 'ts_c3', nodeAId: 'ts_sw1', nodeBId: 'ts_pc1', portA: 'Fa0/1', portB: 'Eth0', cableType: 'straight' },
          { id: 'ts_c4', nodeAId: 'ts_sw2', nodeBId: 'ts_srv', portA: 'Fa0/1', portB: 'Eth0', cableType: 'straight' }
        ],
        notes: [
          { id: 'ts_n1', x: 80, y: 175, text: 'Subred A: 192.168.10.0/24', color: '#bbf7d0' },
          { id: 'ts_n2', x: 460, y: 175, text: 'Subred B: 192.168.20.0/24', color: '#bae6fd' }
        ]
      }
    },
    {
      id: 'vlan-trunk',
      title: 'VLANs y Enlace Trunk',
      description: 'Dos Switches unidos por trunk (Fa0/24) separando VLAN 10 (Ventas) y VLAN 20 (TI). Ideal para probar segmentación L2.',
      data: {
        version: 2,
        nodes: [
          {
            id: 'vt_sw1', x: 200, y: 140,
            config: {
              type: 'Switch', hostname: 'SW_PISO1', name: 'SW_PISO1',
              vlans: { 1: 'default', 10: 'Ventas', 20: 'TI' },
              interfaces: {
                'Fa0/1': { ip: '', mask: '', status: 'up', mode: 'access', vlan: 10 },
                'Fa0/2': { ip: '', mask: '', status: 'up', mode: 'access', vlan: 20 },
                'Fa0/24': { ip: '', mask: '', status: 'up', mode: 'trunk', vlan: 1, allowedVlans: 'all' }
              }
            }
          },
          {
            id: 'vt_sw2', x: 470, y: 140,
            config: {
              type: 'Switch', hostname: 'SW_PISO2', name: 'SW_PISO2',
              vlans: { 1: 'default', 10: 'Ventas', 20: 'TI' },
              interfaces: {
                'Fa0/1': { ip: '', mask: '', status: 'up', mode: 'access', vlan: 10 },
                'Fa0/2': { ip: '', mask: '', status: 'up', mode: 'access', vlan: 20 },
                'Fa0/24': { ip: '', mask: '', status: 'up', mode: 'trunk', vlan: 1, allowedVlans: 'all' }
              }
            }
          },
          {
            id: 'vt_pc1', x: 110, y: 310,
            config: { type: 'PC', hostname: 'VENTAS_1', name: 'VENTAS_1', ip: '10.0.10.11', mask: '255.255.255.0' }
          },
          {
            id: 'vt_pc2', x: 260, y: 310,
            config: { type: 'PC', hostname: 'TI_1', name: 'TI_1', ip: '10.0.20.11', mask: '255.255.255.0' }
          },
          {
            id: 'vt_pc3', x: 400, y: 310,
            config: { type: 'PC', hostname: 'VENTAS_2', name: 'VENTAS_2', ip: '10.0.10.12', mask: '255.255.255.0' }
          },
          {
            id: 'vt_pc4', x: 550, y: 310,
            config: { type: 'PC', hostname: 'TI_2', name: 'TI_2', ip: '10.0.20.12', mask: '255.255.255.0' }
          }
        ],
        connections: [
          { id: 'vt_c1', nodeAId: 'vt_sw1', nodeBId: 'vt_sw2', portA: 'Fa0/24', portB: 'Fa0/24', cableType: 'crossover' },
          { id: 'vt_c2', nodeAId: 'vt_sw1', nodeBId: 'vt_pc1', portA: 'Fa0/1', portB: 'Eth0', cableType: 'straight' },
          { id: 'vt_c3', nodeAId: 'vt_sw1', nodeBId: 'vt_pc2', portA: 'Fa0/2', portB: 'Eth0', cableType: 'straight' },
          { id: 'vt_c4', nodeAId: 'vt_sw2', nodeBId: 'vt_pc3', portA: 'Fa0/1', portB: 'Eth0', cableType: 'straight' },
          { id: 'vt_c5', nodeAId: 'vt_sw2', nodeBId: 'vt_pc4', portA: 'Fa0/2', portB: 'Eth0', cableType: 'straight' }
        ],
        notes: [
          { id: 'vt_n1', x: 280, y: 92, text: 'TRUNK 802.1Q (Fa0/24)', color: '#fde68a' },
          { id: 'vt_n2', x: 100, y: 390, text: 'VLAN 10: 10.0.10.x · VLAN 20: 10.0.20.x', color: '#e9d5ff' }
        ]
      }
    }
  ];

  function loadTemplate(templateId) {
    const tpl = TEMPLATES.find(t => t.id === templateId);
    if (!tpl) return;
    applyProjectData(tpl.data, { fit: true });
    global.NetState.pushHistory();
    global.NetState.log(`Plantilla cargada: ${tpl.title}`, 'sys');
    global.NetState.showToast(`Plantilla "${tpl.title}" cargada`, 'ok');
  }

  global.NetStorage = {
    scheduleAutosave,
    loadAutosave,
    clearWorkspace,
    applyProjectData,
    saveProject,
    loadProject,
    exportPNG,
    TEMPLATES,
    loadTemplate
  };
})(window);
