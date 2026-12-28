/* ==========================================================================
   canvas.js - Konva stage, vector device icons, cables/LEDs, zoom/pan,
               notes, and animated packet visualization
   ========================================================================== */

(function (global) {
  'use strict';

  const NODE_W = 76;
  const NODE_H = 52;
  const MIN_SCALE = 0.35;
  const MAX_SCALE = 2.6;

  let stage = null;
  let cablesLayer = null;
  let nodesLayer = null;
  let notesLayer = null;
  let fxLayer = null;
  let resizeObserver = null;

  // Pinch-to-zoom tracking
  let lastCenter = null;
  let lastDist = 0;

  function init() {
    const container = document.getElementById('canvas-container');
    if (!container || typeof Konva === 'undefined') {
      if (global.NetState) {
        global.NetState.log('Error: No se pudo cargar Konva.', 'error');
      }
      return;
    }

    stage = new Konva.Stage({
      container: 'canvas-container',
      width: Math.max(container.clientWidth, 100),
      height: Math.max(container.clientHeight, 100),
      draggable: true
    });

    cablesLayer = new Konva.Layer();
    notesLayer = new Konva.Layer();
    nodesLayer = new Konva.Layer();
    fxLayer = new Konva.Layer({ listening: false });

    stage.add(cablesLayer, notesLayer, nodesLayer, fxLayer);

    // Wheel zoom (desktop)
    stage.on('wheel', handleWheelZoom);

    // Pinch zoom (mobile / APK WebView)
    const content = stage.content;
    content.addEventListener('touchmove', handleTouchMove, { passive: false });
    content.addEventListener('touchend', handleTouchEnd);

    // Clear selection when clicking empty stage in connect mode
    stage.on('click tap', function (e) {
      if (e.target === stage && global.NetState.state.selectedNodeA) {
        resetConnectSelection();
      }
    });

    stage.on('dragend', function (e) {
      if (e.target === stage) {
        global.NetStorage.scheduleAutosave();
      }
    });

    // Responsive resize observer
    window.addEventListener('resize', handleResize);
    window.addEventListener('orientationchange', () => setTimeout(handleResize, 120));
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(handleResize);
      resizeObserver.observe(container);
    }

    updateZoomReadout();
    updateEmptyState();
  }

  function getStage() {
    return stage;
  }

  function handleResize() {
    if (!stage) return;
    const container = document.getElementById('canvas-container');
    if (!container) return;
    const w = Math.max(container.clientWidth, 1);
    const h = Math.max(container.clientHeight, 1);
    stage.width(w);
    stage.height(h);
    stage.batchDraw();
  }

  /* -------------------- Zoom & Pan -------------------- */

  function handleWheelZoom(e) {
    e.evt.preventDefault();
    const oldScale = stage.scaleX();
    const pointer = stage.getPointerPosition();
    if (!pointer) return;

    const scaleBy = 1.09;
    const direction = e.evt.deltaY > 0 ? -1 : 1;
    const nextScale = clamp(direction > 0 ? oldScale * scaleBy : oldScale / scaleBy, MIN_SCALE, MAX_SCALE);

    zoomAtPoint(nextScale, pointer);
  }

  function zoomAtPoint(nextScale, point) {
    const oldScale = stage.scaleX();
    const mousePointTo = {
      x: (point.x - stage.x()) / oldScale,
      y: (point.y - stage.y()) / oldScale
    };
    stage.scale({ x: nextScale, y: nextScale });
    stage.position({
      x: point.x - mousePointTo.x * nextScale,
      y: point.y - mousePointTo.y * nextScale
    });
    updateZoomReadout();
    stage.batchDraw();
  }

  function zoomBy(factor) {
    if (!stage) return;
    const center = { x: stage.width() / 2, y: stage.height() / 2 };
    const nextScale = clamp(stage.scaleX() * factor, MIN_SCALE, MAX_SCALE);
    zoomAtPoint(nextScale, center);
    global.NetStorage.scheduleAutosave();
  }

  function resetZoom() {
    setViewport(0, 0, 1);
    global.NetStorage.scheduleAutosave();
  }

  function setViewport(x, y, scale) {
    if (!stage) return;
    stage.position({ x, y });
    const s = clamp(scale || 1, MIN_SCALE, MAX_SCALE);
    stage.scale({ x: s, y: s });
    updateZoomReadout();
    stage.batchDraw();
  }

  function fitToContent() {
    if (!stage) return;
    const { state } = global.NetState;
    if (state.nodes.length === 0) {
      resetZoom();
      return;
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    state.nodes.forEach(n => {
      minX = Math.min(minX, n.x() - 25);
      minY = Math.min(minY, n.y() - 20);
      maxX = Math.max(maxX, n.x() + NODE_W + 25);
      maxY = Math.max(maxY, n.y() + NODE_H + 40);
    });
    state.notes.forEach(n => {
      minX = Math.min(minX, n.x() - 10);
      minY = Math.min(minY, n.y() - 10);
      maxX = Math.max(maxX, n.x() + n.width() + 20);
      maxY = Math.max(maxY, n.y() + 40);
    });
    const contentW = Math.max(maxX - minX, 120);
    const contentH = Math.max(maxY - minY, 120);
    const pad = 42;
    const scaleX = (stage.width() - pad * 2) / contentW;
    const scaleY = (stage.height() - pad * 2) / contentH;
    const scale = clamp(Math.min(scaleX, scaleY, 1.15), MIN_SCALE, MAX_SCALE);
    const x = (stage.width() - contentW * scale) / 2 - minX * scale;
    const y = (stage.height() - contentH * scale) / 2 - minY * scale;
    setViewport(x, y, scale);
  }

  function updateZoomReadout() {
    const el = document.getElementById('zoom-readout');
    if (el && stage) {
      el.textContent = `${Math.round(stage.scaleX() * 100)}%`;
    }
  }

  function getDistance(p1, p2) {
    return Math.hypot(p2.x - p1.x, p2.y - p1.y);
  }

  function getCenter(p1, p2) {
    return { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
  }

  function handleTouchMove(e) {
    const touch1 = e.touches[0];
    const touch2 = e.touches[1];
    if (touch1 && touch2) {
      e.preventDefault();
      if (stage.isDragging()) stage.stopDrag();
      const rect = stage.content.getBoundingClientRect();
      const p1 = { x: touch1.clientX - rect.left, y: touch1.clientY - rect.top };
      const p2 = { x: touch2.clientX - rect.left, y: touch2.clientY - rect.top };
      const newCenter = getCenter(p1, p2);
      const dist = getDistance(p1, p2);
      if (!lastCenter) {
        lastCenter = newCenter;
        lastDist = dist;
        return;
      }
      const oldScale = stage.scaleX();
      const pointTo = {
        x: (lastCenter.x - stage.x()) / oldScale,
        y: (lastCenter.y - stage.y()) / oldScale
      };
      const scale = clamp(oldScale * (dist / (lastDist || dist)), MIN_SCALE, MAX_SCALE);
      stage.scale({ x: scale, y: scale });
      const dx = newCenter.x - lastCenter.x;
      const dy = newCenter.y - lastCenter.y;
      stage.position({
        x: newCenter.x - pointTo.x * scale + dx,
        y: newCenter.y - pointTo.y * scale + dy
      });
      lastDist = dist;
      lastCenter = newCenter;
      updateZoomReadout();
      stage.batchDraw();
    }
  }

  function handleTouchEnd() {
    lastDist = 0;
    lastCenter = null;
  }

  function clamp(v, min, max) {
    return Math.min(Math.max(v, min), max);
  }

  /* -------------------- Crisp Vector Device Symbols -------------------- */

  function drawDeviceIcon(type) {
    const iconGroup = new Konva.Group({ listening: false });

    if (type === 'Router') {
      // Cisco-style circular router symbol with crossed arrows
      iconGroup.add(new Konva.Circle({
        x: NODE_W / 2, y: NODE_H / 2 - 1, radius: 16,
        fill: '#0f2942', stroke: '#38bdf8', strokeWidth: 2
      }));
      iconGroup.add(new Konva.Line({
        points: [NODE_W / 2 - 9, NODE_H / 2 - 1, NODE_W / 2 + 9, NODE_H / 2 - 1],
        stroke: '#7dd3fc', strokeWidth: 1.8, lineCap: 'round'
      }));
      iconGroup.add(new Konva.Line({
        points: [NODE_W / 2, NODE_H / 2 - 10, NODE_W / 2, NODE_H / 2 + 8],
        stroke: '#7dd3fc', strokeWidth: 1.8, lineCap: 'round'
      }));
      // Small arrow heads
      iconGroup.add(new Konva.Line({
        points: [NODE_W / 2 + 6, NODE_H / 2 - 4, NODE_W / 2 + 9.5, NODE_H / 2 - 1, NODE_W / 2 + 6, NODE_H / 2 + 2],
        stroke: '#7dd3fc', strokeWidth: 1.5, lineCap: 'round', lineJoin: 'round'
      }));
      iconGroup.add(new Konva.Line({
        points: [NODE_W / 2 - 6, NODE_H / 2 - 4, NODE_W / 2 - 9.5, NODE_H / 2 - 1, NODE_W / 2 - 6, NODE_H / 2 + 2],
        stroke: '#7dd3fc', strokeWidth: 1.5, lineCap: 'round', lineJoin: 'round'
      }));
      iconGroup.add(new Konva.Line({
        points: [NODE_W / 2 - 3, NODE_H / 2 - 7, NODE_W / 2, NODE_H / 2 - 10.5, NODE_W / 2 + 3, NODE_H / 2 - 7],
        stroke: '#7dd3fc', strokeWidth: 1.5, lineCap: 'round', lineJoin: 'round'
      }));
      iconGroup.add(new Konva.Line({
        points: [NODE_W / 2 - 3, NODE_H / 2 + 5, NODE_W / 2, NODE_H / 2 + 8.5, NODE_W / 2 + 3, NODE_H / 2 + 5],
        stroke: '#7dd3fc', strokeWidth: 1.5, lineCap: 'round', lineJoin: 'round'
      }));
    } else if (type === 'Switch') {
      // L2 switch chassis with opposing arrows
      iconGroup.add(new Konva.Rect({
        x: 16, y: 14, width: 44, height: 22, cornerRadius: 4,
        fill: '#0f2f2b', stroke: '#2dd4bf', strokeWidth: 1.8
      }));
      iconGroup.add(new Konva.Line({
        points: [24, 21, 52, 21], stroke: '#5eead4', strokeWidth: 1.6, lineCap: 'round'
      }));
      iconGroup.add(new Konva.Line({
        points: [48, 18, 52, 21, 48, 24], stroke: '#5eead4', strokeWidth: 1.5, lineCap: 'round', lineJoin: 'round'
      }));
      iconGroup.add(new Konva.Line({
        points: [24, 29, 52, 29], stroke: '#5eead4', strokeWidth: 1.6, lineCap: 'round'
      }));
      iconGroup.add(new Konva.Line({
        points: [28, 26, 24, 29, 28, 32], stroke: '#5eead4', strokeWidth: 1.5, lineCap: 'round', lineJoin: 'round'
      }));
    } else if (type === 'Servidor') {
      // Rack server tower with drive bays & status LEDs
      iconGroup.add(new Konva.Rect({
        x: 22, y: 9, width: 32, height: 34, cornerRadius: 4,
        fill: '#1f2937', stroke: '#60a5fa', strokeWidth: 1.8
      }));
      [15, 24, 33].forEach((yy, idx) => {
        iconGroup.add(new Konva.Line({
          points: [27, yy, 44, yy], stroke: '#93c5fd', strokeWidth: 2, lineCap: 'round'
        }));
        iconGroup.add(new Konva.Circle({
          x: 49, y: yy, radius: 1.8, fill: idx === 0 ? '#22c55e' : '#38bdf8'
        }));
      });
    } else {
      // Desktop PC monitor + base
      iconGroup.add(new Konva.Rect({
        x: 20, y: 11, width: 36, height: 23, cornerRadius: 3,
        fill: '#16202e', stroke: '#94a3b8', strokeWidth: 1.8
      }));
      iconGroup.add(new Konva.Rect({
        x: 23, y: 14, width: 30, height: 17, cornerRadius: 1,
        fill: '#0b1929'
      }));
      iconGroup.add(new Konva.Line({
        points: [38, 34, 38, 39], stroke: '#94a3b8', strokeWidth: 2.2
      }));
      iconGroup.add(new Konva.Line({
        points: [28, 40, 48, 40], stroke: '#94a3b8', strokeWidth: 2.2, lineCap: 'round'
      }));
    }
    return iconGroup;
  }

  /* -------------------- Devices -------------------- */

  function addDevice(type, opts) {
    const o = opts || {};
    const { state, createNetConfig, getPrimaryIp, log, pushHistory } = global.NetState;

    state.deviceCount++;
    const defaultName = `${type === 'Servidor' ? 'SRV' : type === 'Router' ? 'RTR' : type === 'Switch' ? 'SW' : 'PC'}_${state.deviceCount}`;
    const config = o.config || createNetConfig(type, defaultName, { ip: o.ip || '' });

    // Place near center of current viewport if no coordinates provided
    let xPos = o.x;
    let yPos = o.y;
    if (typeof xPos !== 'number' || typeof yPos !== 'number') {
      const scale = stage.scaleX();
      const offset = ((state.deviceCount - 1) % 6) * 26 - 65;
      xPos = Math.round((stage.width() / 2 - stage.x()) / scale - NODE_W / 2 + offset);
      yPos = Math.round((stage.height() / 2 - stage.y()) / scale - NODE_H / 2 + offset * 0.6);
    }

    const group = new Konva.Group({
      x: xPos,
      y: yPos,
      draggable: state.currentMode === 'move',
      id: o.id || `node_${Date.now()}_${state.deviceCount}`
    });

    group.attrs.netConfig = config;

    const strokeColor = type === 'Router' ? '#38bdf8' : type === 'Switch' ? '#2dd4bf' : type === 'Servidor' ? '#60a5fa' : '#475569';
    const card = new Konva.Rect({
      width: NODE_W,
      height: NODE_H,
      fill: '#161f2b',
      stroke: strokeColor,
      strokeWidth: 1.6,
      cornerRadius: 10,
      shadowColor: 'rgba(0,0,0,0.45)',
      shadowBlur: 10,
      shadowOffsetY: 3,
      id: 'node-card'
    });
    group.attrs.baseStroke = strokeColor;

    const icon = drawDeviceIcon(type);

    // Service badge (DHCP/DNS) positioned cleanly above the server card
    const srvBadge = new Konva.Text({
      x: -10, y: -13, width: NODE_W + 20, text: '', fontSize: 8.5, fontStyle: 'bold',
      fontFamily: 'monospace', fill: '#fbbf24', align: 'center', id: 'label-badge', listening: false
    });

    const labelName = new Konva.Text({
      x: -24, y: NODE_H + 5, width: NODE_W + 48,
      text: config.hostname || config.name,
      fontSize: 11, fontStyle: 'bold', fill: '#e6edf3', align: 'center',
      id: 'label-name', listening: false
    });

    const primaryIp = getPrimaryIp(config);
    const labelIp = new Konva.Text({
      x: -30, y: NODE_H + 19, width: NODE_W + 60,
      text: primaryIp ? primaryIp : '',
      fontSize: 9.5, fontFamily: 'monospace', fill: '#4ade80', align: 'center',
      id: 'label-ip', listening: false
    });

    group.add(card, icon, srvBadge, labelName, labelIp);
    nodesLayer.add(group);
    state.nodes.push(group);

    updateNodeVisual(group);

    group.on('mouseenter', function () {
      if (state.currentMode === 'move') stage.content.style.cursor = 'pointer';
    });
    group.on('mouseleave', function () {
      stage.content.style.cursor = '';
    });

    group.on('dragmove', function () {
      updateConnections();
    });

    group.on('dragend', function () {
      pushHistory();
    });

    group.on('click tap', function (e) {
      e.cancelBubble = true;
      handleNodeTap(group);
    });

    nodesLayer.batchDraw();
    updateEmptyState();

    if (!o.skipHistory) {
      log(`Agregado ${type}: ${config.hostname}`, 'info');
      pushHistory();
    }
    return group;
  }

  function handleNodeTap(group) {
    const { state, log, showToast } = global.NetState;

    if (state.currentMode === 'delete') {
      deleteNode(group);
      return;
    }

    if (state.currentMode === 'connect') {
      if (!state.selectedNodeA) {
        state.selectedNodeA = group;
        const card = group.findOne('#node-card');
        if (card) {
          card.stroke('#f59e0b');
          card.strokeWidth(2.6);
        }
        nodesLayer.batchDraw();
        log(`Origen cable: ${group.attrs.netConfig.hostname}. Toca el equipo destino.`, 'sys');
        global.NetApp.updateModeIndicator(`Cableando desde ${group.attrs.netConfig.hostname} → elige destino`);
      } else if (state.selectedNodeA === group) {
        resetConnectSelection();
      } else {
        const nodeA = state.selectedNodeA;
        const nodeB = group;
        resetConnectSelection();
        if (global.NetApp && global.NetApp.openCableModal) {
          global.NetApp.openCableModal(nodeA, nodeB);
        } else {
          createCable(nodeA, nodeB);
        }
      }
      return;
    }

    if (state.currentMode === 'move') {
      if (global.NetApp && global.NetApp.openConfigModal) {
        global.NetApp.openConfigModal(group);
      } else {
        showToast(group.attrs.netConfig.hostname, 'info');
      }
    }
  }

  function resetConnectSelection() {
    const { state } = global.NetState;
    if (state.selectedNodeA) {
      const card = state.selectedNodeA.findOne('#node-card');
      if (card) {
        card.stroke(state.selectedNodeA.attrs.baseStroke || '#38bdf8');
        card.strokeWidth(1.6);
      }
      state.selectedNodeA = null;
      nodesLayer.batchDraw();
    }
    if (global.NetApp && global.NetApp.updateModeIndicator) {
      global.NetApp.updateModeIndicator();
    }
  }

  function updateNodeVisual(group) {
    if (!group || !group.attrs.netConfig) return;
    const conf = group.attrs.netConfig;
    const nameEl = group.findOne('#label-name');
    const ipEl = group.findOne('#label-ip');
    const badgeEl = group.findOne('#label-badge');

    if (nameEl) nameEl.text(conf.hostname || conf.name);
    const pip = global.NetState.getPrimaryIp(conf);
    if (ipEl) ipEl.text(pip || '');

    if (badgeEl) {
      const tags = [];
      if (conf.type === 'Servidor') {
        if (conf.dhcpEnabled) tags.push('DHCP');
        if (conf.dnsEnabled) tags.push('DNS');
      }
      badgeEl.text(tags.join('·'));
    }
  }

  /* -------------------- Cables & LEDs -------------------- */

  function createCable(nodeA, nodeB, opts) {
    const o = opts || {};
    const { state, getFreePorts, inferCableType, log, showToast, pushHistory } = global.NetState;

    if (!nodeA || !nodeB || nodeA === nodeB) return null;

    const freeA = getFreePorts(nodeA);
    const freeB = getFreePorts(nodeB);
    const portA = o.portA || freeA[0];
    const portB = o.portB || freeB[0];

    if (!portA || !portB) {
      if (!o.silent) {
        showToast('No hay puertos libres en uno de los equipos', 'warn');
        log(`Sin puertos libres entre ${nodeA.attrs.netConfig.hostname} y ${nodeB.attrs.netConfig.hostname}`, 'warn');
      }
      return null;
    }

    // Prevent duplicate cable between exact same pair of nodes & ports
    const duplicate = state.connections.some(c =>
      (c.nodeA === nodeA && c.nodeB === nodeB && c.portA === portA && c.portB === portB) ||
      (c.nodeA === nodeB && c.nodeB === nodeA && c.portA === portB && c.portB === portA)
    );
    if (duplicate) {
      if (!o.silent) showToast('Ese enlace ya existe', 'warn');
      return null;
    }

    const cableType = o.cableType || inferCableType(nodeA, portA, nodeB, portB);
    state.connCount++;
    const connId = o.id || `conn_${Date.now()}_${state.connCount}`;

    const line = new Konva.Line({
      stroke: getCableColor(cableType),
      strokeWidth: 2.6,
      hitStrokeWidth: 14,
      dash: cableType === 'crossover' ? [7, 5] : cableType === 'console' ? [3, 4] : [],
      points: [0, 0, 0, 0],
      lineCap: 'round'
    });

    const ledA = new Konva.Circle({ radius: 4.5, fill: '#22c55e', stroke: '#0b0f14', strokeWidth: 1.2 });
    const ledB = new Konva.Circle({ radius: 4.5, fill: '#22c55e', stroke: '#0b0f14', strokeWidth: 1.2 });

    const labelA = new Konva.Text({
      text: shortPort(portA), fontSize: 8.5, fontFamily: 'monospace',
      fill: '#9aa7b8', listening: false
    });
    const labelB = new Konva.Text({
      text: shortPort(portB), fontSize: 8.5, fontFamily: 'monospace',
      fill: '#9aa7b8', listening: false
    });

    const conn = { id: connId, nodeA, nodeB, portA, portB, cableType, line, ledA, ledB, labelA, labelB };

    line.on('click tap', function (e) {
      if (state.currentMode === 'delete') {
        e.cancelBubble = true;
        deleteCable(conn);
      } else if (state.currentMode === 'move') {
        e.cancelBubble = true;
        const stA = getPortStatus(nodeA, portA);
        const stB = getPortStatus(nodeB, portB);
        showToast(`${nodeA.attrs.netConfig.hostname} ${portA} (${stA}) ↔ ${nodeB.attrs.netConfig.hostname} ${portB} (${stB})`, 'info', 3000);
      }
    });

    line.on('mouseenter', function () {
      line.strokeWidth(3.8);
      cablesLayer.batchDraw();
    });
    line.on('mouseleave', function () {
      line.strokeWidth(2.6);
      cablesLayer.batchDraw();
    });

    cablesLayer.add(line, ledA, ledB, labelA, labelB);
    state.connections.push(conn);
    updateSingleConnection(conn);
    cablesLayer.batchDraw();

    if (!o.silent) {
      log(`Cableado (${cableType}): ${nodeA.attrs.netConfig.hostname} [${portA}] ↔ ${nodeB.attrs.netConfig.hostname} [${portB}]`, 'ok');
    }
    if (!o.skipHistory) pushHistory();
    return conn;
  }

  function getCableColor(type) {
    if (type === 'crossover') return '#f59e0b';
    if (type === 'serial') return '#f472b6';
    if (type === 'console') return '#38bdf8';
    return '#22c55e';
  }

  function shortPort(port) {
    return (port || '').replace('Gig', 'Gi').replace('Eth', 'Et');
  }

  function getPortStatus(node, portName) {
    const iface = node.attrs.netConfig.interfaces && node.attrs.netConfig.interfaces[portName];
    return iface ? (iface.status || 'up') : 'up';
  }

  function updateSingleConnection(conn) {
    const x1 = conn.nodeA.x() + NODE_W / 2;
    const y1 = conn.nodeA.y() + NODE_H / 2;
    const x2 = conn.nodeB.x() + NODE_W / 2;
    const y2 = conn.nodeB.y() + NODE_H / 2;

    conn.line.points([x1, y1, x2, y2]);

    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;

    const ledOffset = Math.min(44, len * 0.24);
    const labelOffsetA = uy > 0.35 ? Math.min(82, len * 0.42) : Math.min(60, len * 0.34);
    const labelOffsetB = uy < -0.35 ? Math.min(82, len * 0.42) : Math.min(60, len * 0.34);

    conn.ledA.position({ x: x1 + ux * ledOffset, y: y1 + uy * ledOffset });
    conn.ledB.position({ x: x2 - ux * ledOffset, y: y2 - uy * ledOffset });

    const upA = getPortStatus(conn.nodeA, conn.portA) === 'up';
    const upB = getPortStatus(conn.nodeB, conn.portB) === 'up';
    const linkUp = upA && upB;

    conn.ledA.fill(upA ? '#22c55e' : '#ef4444');
    conn.ledB.fill(upB ? '#22c55e' : '#ef4444');
    conn.line.stroke(linkUp ? getCableColor(conn.cableType) : '#ef4444');
    conn.line.opacity(linkUp ? 0.92 : 0.65);

    // Offset label perpendicular to cable to stay clear of line and device labels
    const nx = -uy * 13;
    const ny = ux * 13;
    const shiftA = uy > 0.35 ? (ux < 0 ? -18 : 6) : -14;
    const shiftB = uy < -0.35 ? (ux > 0 ? -18 : 6) : -14;
    conn.labelA.position({ x: x1 + ux * labelOffsetA + nx + shiftA, y: y1 + uy * labelOffsetA + ny - 5 });
    conn.labelB.position({ x: x2 - ux * labelOffsetB + nx + shiftB, y: y2 - uy * labelOffsetB + ny - 5 });
  }

  function updateConnections() {
    global.NetState.state.connections.forEach(updateSingleConnection);
    cablesLayer.batchDraw();
  }

  function deleteCable(conn) {
    const { state, log, pushHistory } = global.NetState;
    conn.line.destroy();
    conn.ledA.destroy();
    conn.ledB.destroy();
    conn.labelA.destroy();
    conn.labelB.destroy();
    state.connections = state.connections.filter(c => c !== conn);
    cablesLayer.batchDraw();
    log(`Enlace eliminado: ${conn.nodeA.attrs.netConfig.hostname} ↔ ${conn.nodeB.attrs.netConfig.hostname}`, 'warn');
    pushHistory();
  }

  function deleteNode(nodeGroup) {
    const { state, log, pushHistory } = global.NetState;
    const name = nodeGroup.attrs.netConfig.hostname;

    state.connections = state.connections.filter(conn => {
      if (conn.nodeA === nodeGroup || conn.nodeB === nodeGroup) {
        conn.line.destroy();
        conn.ledA.destroy();
        conn.ledB.destroy();
        conn.labelA.destroy();
        conn.labelB.destroy();
        return false;
      }
      return true;
    });

    if (state.selectedNodeA === nodeGroup) state.selectedNodeA = null;
    state.nodes = state.nodes.filter(n => n !== nodeGroup);
    nodeGroup.destroy();
    cablesLayer.batchDraw();
    nodesLayer.batchDraw();
    updateEmptyState();
    log(`Dispositivo eliminado: ${name}`, 'warn');
    pushHistory();
  }

  /* -------------------- Notes (Draggable, Editable, Deletable, Saved) -------------------- */

  function addNoteObject(opts) {
    const o = opts || {};
    const { state, pushHistory, log } = global.NetState;

    state.noteCount++;
    const scale = stage.scaleX();
    const xPos = typeof o.x === 'number' ? o.x : Math.round((stage.width() / 2 - stage.x()) / scale - 80);
    const yPos = typeof o.y === 'number' ? o.y : Math.round((stage.height() / 2 - stage.y()) / scale - 40);
    const text = o.text || 'Red LAN 192.168.1.0/24';
    const color = o.color || '#fde68a';

    const group = new Konva.Group({
      x: xPos,
      y: yPos,
      draggable: state.currentMode === 'move',
      id: o.id || `note_${Date.now()}_${state.noteCount}`
    });
    group.attrs.noteText = text;
    group.attrs.noteColor = color;

    const textNode = new Konva.Text({
      text: text,
      fontSize: 12,
      fontStyle: 'bold',
      fill: '#0f172a',
      padding: 6,
      id: 'note-text'
    });

    const bg = new Konva.Rect({
      width: Math.max(textNode.width(), 60),
      height: Math.max(textNode.height(), 24),
      fill: color,
      cornerRadius: 6,
      opacity: 0.92,
      shadowColor: 'rgba(0,0,0,0.3)',
      shadowBlur: 6,
      id: 'note-bg'
    });

    group.add(bg, textNode);
    group.width(bg.width());
    group.height(bg.height());

    group.on('click tap', function (e) {
      e.cancelBubble = true;
      if (state.currentMode === 'delete') {
        deleteNote(group);
      } else if (state.currentMode === 'move' && global.NetApp && global.NetApp.openNoteModal) {
        global.NetApp.openNoteModal(group);
      }
    });

    group.on('dragend', function () {
      pushHistory();
    });

    notesLayer.add(group);
    state.notes.push(group);
    notesLayer.batchDraw();

    if (!o.skipHistory) {
      log(`Nota agregada: "${text.slice(0, 40)}"`, 'info');
      pushHistory();
    }
    return group;
  }

  function updateNoteObject(group, newText, newColor) {
    group.attrs.noteText = newText;
    group.attrs.noteColor = newColor || group.attrs.noteColor || '#fde68a';
    const textNode = group.findOne('#note-text');
    const bg = group.findOne('#note-bg');
    if (textNode) textNode.text(newText);
    if (bg && textNode) {
      bg.width(Math.max(textNode.width(), 60));
      bg.height(Math.max(textNode.height(), 24));
      bg.fill(group.attrs.noteColor);
      group.width(bg.width());
      group.height(bg.height());
    }
    notesLayer.batchDraw();
    global.NetState.pushHistory();
  }

  function deleteNote(group) {
    const { state, pushHistory, log } = global.NetState;
    state.notes = state.notes.filter(n => n !== group);
    group.destroy();
    notesLayer.batchDraw();
    log('Nota eliminada.', 'warn');
    pushHistory();
  }

  /* -------------------- Packet Animation -------------------- */

  function animatePacketPath(hops, opts) {
    if (!fxLayer || !Array.isArray(hops) || hops.length < 2) return;
    const o = opts || {};
    const color = o.color || '#22c55e';
    const durationPerHop = o.durationPerHop || 320;
    const failed = Boolean(o.failed);
    const segments = [];

    for (let i = 0; i < hops.length - 1; i++) {
      const a = global.NetState.findNodeById(hops[i].nodeId);
      const b = global.NetState.findNodeById(hops[i + 1].nodeId);
      if (a && b) segments.push({ a, b });
    }
    if (segments.length === 0) return;

    const dot = new Konva.Circle({
      radius: 6,
      fill: color,
      stroke: '#ffffff',
      strokeWidth: 1.5,
      shadowColor: color,
      shadowBlur: 12,
      listening: false
    });
    fxLayer.add(dot);

    let idx = 0;
    function step() {
      if (idx >= segments.length) {
        if (failed) {
          dot.fill('#ef4444');
          const last = segments[segments.length - 1].b;
          dot.position({ x: last.x() + NODE_W / 2, y: last.y() + NODE_H / 2 });
          const tween = new Konva.Tween({
            node: dot, duration: 0.35, scaleX: 2.2, scaleY: 2.2, opacity: 0,
            onFinish: () => { dot.destroy(); fxLayer.batchDraw(); }
          });
          tween.play();
        } else if (o.roundTrip) {
          // Animate return trip briefly
          const rev = segments.slice().reverse().map(s => ({ a: s.b, b: s.a }));
          animateSegments(dot, rev, 220, '#38bdf8', () => {
            dot.destroy();
            fxLayer.batchDraw();
          });
        } else {
          dot.destroy();
          fxLayer.batchDraw();
        }
        return;
      }

      const seg = segments[idx];
      const sx = seg.a.x() + NODE_W / 2;
      const sy = seg.a.y() + NODE_H / 2;
      const ex = seg.b.x() + NODE_W / 2;
      const ey = seg.b.y() + NODE_H / 2;
      dot.position({ x: sx, y: sy });

      const tween = new Konva.Tween({
        node: dot,
        x: ex,
        y: ey,
        duration: durationPerHop / 1000,
        easing: Konva.Easings.EaseInOut,
        onFinish: () => {
          idx++;
          step();
        }
      });
      tween.play();
    }
    step();
  }

  function animateSegments(dot, segs, ms, color, done) {
    dot.fill(color);
    let i = 0;
    function next() {
      if (i >= segs.length) {
        if (done) done();
        return;
      }
      const s = segs[i];
      dot.position({ x: s.a.x() + NODE_W / 2, y: s.a.y() + NODE_H / 2 });
      const tw = new Konva.Tween({
        node: dot,
        x: s.b.x() + NODE_W / 2,
        y: s.b.y() + NODE_H / 2,
        duration: ms / 1000,
        onFinish: () => { i++; next(); }
      });
      tw.play();
    }
    next();
  }

  /* -------------------- Utilities -------------------- */

  function setDraggableMode(isMove) {
    const { state } = global.NetState;
    state.nodes.forEach(n => n.draggable(isMove));
    state.notes.forEach(n => n.draggable(isMove));
    if (stage) stage.draggable(isMove);
  }

  function refreshAllVisuals() {
    global.NetState.state.nodes.forEach(updateNodeVisual);
    updateConnections();
    nodesLayer.batchDraw();
    notesLayer.batchDraw();
    cablesLayer.batchDraw();
  }

  function clearAll() {
    const { state } = global.NetState;
    state.connections.forEach(c => {
      c.line.destroy(); c.ledA.destroy(); c.ledB.destroy(); c.labelA.destroy(); c.labelB.destroy();
    });
    state.nodes.forEach(n => n.destroy());
    state.notes.forEach(n => n.destroy());
    state.connections = [];
    state.nodes = [];
    state.notes = [];
    if (fxLayer) fxLayer.destroyChildren();
    if (stage) stage.batchDraw();
  }

  function updateEmptyState() {
    const el = document.getElementById('empty-state');
    if (!el) return;
    const hasAnything = global.NetState.state.nodes.length > 0 || global.NetState.state.notes.length > 0;
    el.style.display = hasAnything ? 'none' : 'block';
  }

  global.NetCanvas = {
    init,
    getStage,
    handleResize,
    zoomBy,
    resetZoom,
    setViewport,
    fitToContent,
    addDevice,
    updateNodeVisual,
    resetConnectSelection,
    createCable,
    updateConnections,
    deleteCable,
    deleteNode,
    addNoteObject,
    updateNoteObject,
    deleteNote,
    animatePacketPath,
    setDraggableMode,
    refreshAllVisuals,
    clearAll,
    updateEmptyState
  };
})(window);
