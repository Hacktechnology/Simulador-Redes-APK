/* ==========================================================================
   app.js - UI controller, modals, tabs, DHCP/DNS/Interfaces forms,
            keyboard shortcuts, responsive drawer & PWA registration
   ========================================================================== */

(function (global) {
  'use strict';

  function init() {
    global.NetCanvas.init();
    setupGlobalEvents();
    setupCliInput();
    renderTemplatesList();

    // Restore autosave if present; otherwise load a clean welcome state
    const restored = global.NetStorage.loadAutosave();
    if (restored) {
      global.NetState.log('Sesión anterior restaurada desde auto-guardado.', 'sys');
    } else {
      global.NetState.log('Simulador listo. Agrega equipos o carga una plantilla para empezar.', 'sys');
    }
    // Capture initial history snapshot
    global.NetState.undoStack = [];
    global.NetState.pushHistory();

    // Register Service Worker for offline PWA support (only over http/https)
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.protocol === 'http:')) {
      navigator.serviceWorker.register('sw.js').catch(() => { /* ignore on unsupported origins */ });
    }

    updateModeIndicator();
  }

  /* -------------------- Global Events & Shortcuts -------------------- */

  function setupGlobalEvents() {
    // Close modals on Escape key; Undo/Redo shortcuts
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        const openModal = document.querySelector('.modal-backdrop.open');
        if (openModal) {
          closeModal(openModal.id);
          return;
        }
        closeSidebar();
        if (global.NetState.state.selectedNodeA) {
          global.NetCanvas.resetConnectSelection();
        }
        return;
      }

      const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
      const isTyping = tag === 'input' || tag === 'textarea' || tag === 'select';
      if (!isTyping && (e.ctrlKey || e.metaKey)) {
        if (e.key.toLowerCase() === 'z' && !e.shiftKey) {
          e.preventDefault();
          global.NetState.undo();
        } else if (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey)) {
          e.preventDefault();
          global.NetState.redo();
        }
      }
    });

    // Close modals when clicking the backdrop itself
    document.querySelectorAll('.modal-backdrop').forEach(bd => {
      bd.addEventListener('click', function (e) {
        if (e.target === bd) closeModal(bd.id);
      });
    });

    // Clear invalid highlight on input edit
    document.addEventListener('input', function (e) {
      if (e.target && e.target.classList && e.target.classList.contains('invalid')) {
        e.target.classList.remove('invalid');
      }
    });
  }

  function setupCliInput() {
    const cliInput = document.getElementById('cli-input');
    if (!cliInput) return;

    cliInput.addEventListener('keydown', function (e) {
      const { state } = global.NetState;
      const group = state.activeConfigGroup;
      if (!group) return;
      const conf = group.attrs.netConfig;

      if (e.key === 'Enter') {
        e.preventDefault();
        runCliFromUI();
      } else if (e.key === 'Tab') {
        e.preventDefault();
        cliInput.value = global.NetCLI.autocomplete(conf, cliInput.value);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const hist = conf.cliHistory || [];
        if (hist.length === 0) return;
        if (state.cliHistoryIdx === -1) {
          state.cliDraft = cliInput.value;
          state.cliHistoryIdx = hist.length - 1;
        } else if (state.cliHistoryIdx > 0) {
          state.cliHistoryIdx--;
        }
        cliInput.value = hist[state.cliHistoryIdx];
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        const hist = conf.cliHistory || [];
        if (state.cliHistoryIdx === -1) return;
        if (state.cliHistoryIdx < hist.length - 1) {
          state.cliHistoryIdx++;
          cliInput.value = hist[state.cliHistoryIdx];
        } else {
          state.cliHistoryIdx = -1;
          cliInput.value = state.cliDraft || '';
        }
      } else if (e.ctrlKey && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (conf.type === 'Router' || conf.type === 'Switch') {
          global.NetCLI.executeCommand(group, '^z');
          syncCliView(conf);
        }
      }
    });
  }

  /* -------------------- Sidebar Drawer (Mobile) -------------------- */

  function toggleSidebar() {
    const sb = document.getElementById('sidebar');
    const bd = document.getElementById('sidebar-backdrop');
    if (!sb) return;
    const opening = !sb.classList.contains('open');
    sb.classList.toggle('open', opening);
    if (bd) bd.classList.toggle('open', opening);
  }

  function closeSidebar() {
    const sb = document.getElementById('sidebar');
    const bd = document.getElementById('sidebar-backdrop');
    if (sb) sb.classList.remove('open');
    if (bd) bd.classList.remove('open');
  }

  /* -------------------- Modes -------------------- */

  function setMode(mode) {
    const { state, log } = global.NetState;
    state.currentMode = mode;

    ['move', 'connect', 'delete'].forEach(m => {
      const b = document.getElementById(`btn-${m}`);
      if (b) b.classList.toggle('active', mode === m);
      const d = document.getElementById(`dock-${m}`);
      if (d) d.classList.toggle('active', mode === m);
    });

    const cc = document.getElementById('canvas-container');
    if (cc) {
      cc.classList.toggle('mode-connect', mode === 'connect');
      cc.classList.toggle('mode-delete', mode === 'delete');
    }

    global.NetCanvas.setDraggableMode(mode === 'move');
    global.NetCanvas.resetConnectSelection();
    updateModeIndicator();
    closeSidebar();
    log(`Modo activo: ${mode === 'move' ? 'MOVER / CONFIGURAR' : mode === 'connect' ? 'CABLEAR' : 'ELIMINAR'}`, 'sys');
  }

  function updateModeIndicator(customText) {
    const el = document.getElementById('mode-indicator');
    if (!el) return;
    const mode = global.NetState.state.currentMode;
    el.className = mode;
    if (customText) {
      el.textContent = customText;
      return;
    }
    if (mode === 'connect') el.textContent = 'Modo Cablear · Toca origen y luego destino';
    else if (mode === 'delete') el.textContent = 'Modo Eliminar · Toca un equipo, cable o nota';
    else el.textContent = 'Mover / Configurar · Toca un equipo para abrir';
  }

  /* -------------------- Log Panel Height -------------------- */

  function toggleLogHeight() {
    const panel = document.getElementById('cisco-log-panel');
    if (!panel) return;
    if (panel.classList.contains('collapsed')) {
      panel.classList.remove('collapsed');
      panel.classList.remove('expanded');
    } else if (panel.classList.contains('expanded')) {
      panel.classList.remove('expanded');
      panel.classList.add('collapsed');
    } else {
      panel.classList.add('expanded');
    }
    setTimeout(() => global.NetCanvas.handleResize(), 200);
  }

  function clearLog() {
    const c = document.getElementById('console-log');
    if (c) c.textContent = '';
    global.NetState.log('Consola limpia.', 'sys');
  }

  /* -------------------- Modal Helpers -------------------- */

  function openModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.add('open');
  }

  function closeModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.remove('open');
  }

  function switchTab(tabId) {
    document.querySelectorAll('#config-modal .tab-btn').forEach(b => {
      b.classList.toggle('active', b.getAttribute('data-tab') === tabId);
    });
    document.querySelectorAll('#config-modal .tab-content').forEach(c => {
      c.classList.toggle('active', c.id === tabId);
    });
    if (tabId === 'tab-cli') {
      const cliInput = document.getElementById('cli-input');
      if (cliInput) setTimeout(() => cliInput.focus(), 50);
    }
  }

  /* -------------------- Device Configuration Modal -------------------- */

  function openConfigModal(group) {
    const { state } = global.NetState;
    state.activeConfigGroup = group;
    state.cliHistoryIdx = -1;
    state.cliDraft = '';

    const conf = group.attrs.netConfig;
    document.getElementById('modal-title').textContent = `${conf.type}: ${conf.hostname}`;
    document.getElementById('modal-subtitle').textContent = `MAC: ${conf.mac}`;

    // Network / IP fields
    document.getElementById('node-name').value = conf.hostname || '';
    document.getElementById('node-ip').value = conf.ip || '';
    document.getElementById('node-mask').value = conf.mask || '255.255.255.0';
    document.getElementById('node-gw').value = conf.gw || '';
    document.getElementById('node-dns').value = conf.dns || '';
    document.getElementById('ping-target-input').value = '';

    // Clear invalid classes
    document.querySelectorAll('#config-modal input.invalid').forEach(i => i.classList.remove('invalid'));

    // Show/hide tabs by device type
    const isNetworkDev = conf.type === 'Switch' || conf.type === 'Router';
    document.getElementById('btn-tab-ifaces').style.display = isNetworkDev ? 'inline-flex' : 'none';
    document.getElementById('btn-tab-services').style.display = conf.type === 'Servidor' ? 'inline-flex' : 'none';
    document.getElementById('dhcp-section').style.display = conf.type === 'PC' ? 'block' : 'none';

    // Populate IP field hints for Routers (IPs are per-interface)
    document.getElementById('router-ip-hint').style.display = conf.type === 'Router' ? 'block' : 'none';
    document.getElementById('host-ip-fields').style.display = conf.type === 'Router' ? 'none' : 'grid';

    // Populate Services (Server)
    if (conf.type === 'Servidor') {
      document.getElementById('srv-dhcp-enable').checked = Boolean(conf.dhcpEnabled);
      document.getElementById('dhcp-start').value = conf.dhcpPoolStart || '192.168.1.100';
      document.getElementById('dhcp-end').value = conf.dhcpPoolEnd || '192.168.1.200';
      document.getElementById('dhcp-mask').value = conf.dhcpMask || '255.255.255.0';
      document.getElementById('dhcp-gw').value = conf.dhcpGateway || conf.gw || '';
      document.getElementById('dhcp-dns').value = conf.dhcpDns || conf.ip || '';
      document.getElementById('srv-dns-enable').checked = Boolean(conf.dnsEnabled);
      renderDnsRecords(conf);
      renderDhcpLeases(conf);
    }

    // Populate Interfaces (Router / Switch)
    if (isNetworkDev) {
      renderInterfacesEditor(conf);
    }

    // Populate per-device CLI buffer & quick chips
    syncCliView(conf);
    renderCliQuickChips(conf);

    switchTab(isNetworkDev ? 'tab-cli' : 'tab-net');
    openModal('config-modal');
  }

  function syncCliView(conf) {
    const screen = document.getElementById('cli-screen');
    const prompt = document.getElementById('cli-prompt-label');
    if (screen) {
      screen.textContent = conf.cliBuffer || global.NetState.getBannerForType(conf.type);
      screen.scrollTop = screen.scrollHeight;
    }
    if (prompt) {
      prompt.textContent = global.NetCLI.getPrompt(conf);
    }
  }

  function renderCliQuickChips(conf) {
    const bar = document.getElementById('cli-quickbar');
    if (!bar) return;
    bar.innerHTML = '';
    const chips = (conf.type === 'Router' || conf.type === 'Switch')
      ? ['enable', 'conf t', 'sh ip int br', 'sh run', conf.type === 'Switch' ? 'sh vlan brief' : 'sh ip route', 'sh mac address-table', '?']
      : ['ipconfig', 'ipconfig /renew', 'arp -a', 'help', 'cls'];

    chips.forEach(cmd => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cli-chip';
      btn.textContent = cmd;
      btn.addEventListener('click', () => {
        const input = document.getElementById('cli-input');
        input.value = cmd;
        runCliFromUI();
      });
      bar.appendChild(btn);
    });
  }

  function runCliFromUI() {
    const group = global.NetState.state.activeConfigGroup;
    const input = document.getElementById('cli-input');
    if (!group || !input) return;
    const cmd = input.value;
    input.value = '';
    global.NetState.state.cliHistoryIdx = -1;
    global.NetCLI.executeCommand(group, cmd);
    const conf = group.attrs.netConfig;
    syncCliView(conf);
    if (conf.type === 'Router' || conf.type === 'Switch') {
      renderInterfacesEditor(conf);
    }
    input.focus();
  }

  function renderInterfacesEditor(conf) {
    const list = document.getElementById('iface-editor-list');
    if (!list) return;
    list.innerHTML = '';

    Object.keys(conf.interfaces).forEach(name => {
      const iface = conf.interfaces[name];
      const row = document.createElement('div');
      row.className = 'iface-row';

      // Name + status LED
      const nameDiv = document.createElement('div');
      nameDiv.className = 'iface-name';
      const led = document.createElement('span');
      led.className = 'status-led ' + (iface.status === 'down' ? 'down' : 'up');
      const txt = document.createElement('span');
      txt.textContent = name;
      nameDiv.appendChild(led);
      nameDiv.appendChild(txt);
      row.appendChild(nameDiv);

      if (conf.type === 'Switch' && name !== 'Vlan1') {
        const modeSel = document.createElement('select');
        ['access', 'trunk'].forEach(m => {
          const opt = document.createElement('option');
          opt.value = m; opt.textContent = m === 'access' ? 'Access' : 'Trunk';
          if ((iface.mode || 'access') === m) opt.selected = true;
          modeSel.appendChild(opt);
        });
        modeSel.addEventListener('change', () => {
          iface.mode = modeSel.value;
          global.NetState.pushHistory();
          global.NetState.log(`${conf.hostname} ${name} -> modo ${iface.mode}`, 'info');
        });
        row.appendChild(modeSel);

        const vlanInput = document.createElement('input');
        vlanInput.type = 'number';
        vlanInput.min = 1; vlanInput.max = 4094;
        vlanInput.value = iface.vlan || 1;
        vlanInput.placeholder = 'VLAN';
        vlanInput.title = 'VLAN ID';
        vlanInput.addEventListener('change', () => {
          const vid = Math.max(1, Math.min(4094, Number(vlanInput.value) || 1));
          iface.vlan = vid;
          if (!conf.vlans[vid]) conf.vlans[vid] = `VLAN${String(vid).padStart(4, '0')}`;
          vlanInput.value = vid;
          global.NetState.pushHistory();
        });
        row.appendChild(vlanInput);
      } else {
        const ipIn = document.createElement('input');
        ipIn.type = 'text';
        ipIn.className = 'mono';
        ipIn.placeholder = 'IP';
        ipIn.value = iface.ip || '';
        ipIn.dataset.ifaceIp = name;
        row.appendChild(ipIn);

        const maskIn = document.createElement('input');
        maskIn.type = 'text';
        maskIn.className = 'mono';
        maskIn.placeholder = '255.255.255.0';
        maskIn.value = iface.mask || '';
        maskIn.dataset.ifaceMask = name;
        row.appendChild(maskIn);
      }

      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'mini-btn';
      toggleBtn.textContent = iface.status === 'down' ? 'Encender' : 'Apagar';
      toggleBtn.addEventListener('click', () => {
        iface.status = iface.status === 'down' ? 'up' : 'down';
        led.className = 'status-led ' + (iface.status === 'down' ? 'down' : 'up');
        toggleBtn.textContent = iface.status === 'down' ? 'Encender' : 'Apagar';
        global.NetCanvas.updateConnections();
        global.NetState.log(`${conf.hostname} ${name} -> ${iface.status.toUpperCase()}`, iface.status === 'up' ? 'ok' : 'warn');
        global.NetState.pushHistory();
      });
      row.appendChild(toggleBtn);

      list.appendChild(row);
    });
  }

  function saveInterfacesFromUI() {
    const group = global.NetState.state.activeConfigGroup;
    if (!group) return;
    const conf = group.attrs.netConfig;
    const { isValidIPv4, isValidMask, showToast } = global.NetState;
    let hasError = false;

    document.querySelectorAll('#iface-editor-list input[data-iface-ip]').forEach(ipIn => {
      const name = ipIn.dataset.ifaceIp;
      const maskIn = document.querySelector(`#iface-editor-list input[data-iface-mask="${name}"]`);
      const ip = ipIn.value.trim();
      const mask = maskIn ? maskIn.value.trim() : '';

      if (ip && !isValidIPv4(ip)) {
        ipIn.classList.add('invalid');
        hasError = true;
        return;
      }
      const useMask = ip ? (mask || '255.255.255.0') : mask;
      if (useMask && !isValidMask(useMask)) {
        if (maskIn) maskIn.classList.add('invalid');
        hasError = true;
        return;
      }
      conf.interfaces[name].ip = ip;
      conf.interfaces[name].mask = ip ? useMask : '';
      if (name === 'Vlan1') {
        conf.ip = ip;
        conf.mask = ip ? useMask : '255.255.255.0';
      }
    });

    if (hasError) {
      showToast('Revisa las IPs o máscaras marcadas en rojo', 'error');
      return;
    }
    global.NetCanvas.updateNodeVisual(group);
    global.NetCanvas.updateConnections();
    global.NetState.pushHistory();
    global.NetState.log(`Interfaces guardadas en ${conf.hostname}`, 'ok');
    showToast('Interfaces actualizadas', 'ok');
  }

  function saveNodeConfig() {
    const group = global.NetState.state.activeConfigGroup;
    if (!group) return;
    const conf = group.attrs.netConfig;
    const { isValidIPv4, isValidMask, showToast, log, pushHistory } = global.NetState;

    const newName = document.getElementById('node-name').value.trim();
    const ipEl = document.getElementById('node-ip');
    const maskEl = document.getElementById('node-mask');
    const gwEl = document.getElementById('node-gw');
    const dnsEl = document.getElementById('node-dns');

    if (conf.type !== 'Router') {
      const ip = ipEl.value.trim();
      const mask = maskEl.value.trim() || '255.255.255.0';
      const gw = gwEl.value.trim();
      const dns = dnsEl.value.trim();

      let invalid = false;
      if (ip && !isValidIPv4(ip)) { ipEl.classList.add('invalid'); invalid = true; }
      if (mask && !isValidMask(mask)) { maskEl.classList.add('invalid'); invalid = true; }
      if (gw && !isValidIPv4(gw)) { gwEl.classList.add('invalid'); invalid = true; }
      if (dns && !isValidIPv4(dns)) { dnsEl.classList.add('invalid'); invalid = true; }

      if (invalid) {
        showToast('Revisa los campos IP marcados en rojo', 'error');
        return;
      }

      conf.ip = ip;
      conf.mask = mask;
      conf.gw = gw;
      conf.dns = dns;

      if (conf.type === 'Switch' && conf.interfaces.Vlan1) {
        conf.interfaces.Vlan1.ip = ip;
        conf.interfaces.Vlan1.mask = mask;
      } else if (conf.interfaces.Eth0) {
        conf.interfaces.Eth0.ip = ip;
        conf.interfaces.Eth0.mask = mask;
      }
    }

    if (newName) {
      conf.name = newName;
      conf.hostname = newName;
      document.getElementById('modal-title').textContent = `${conf.type}: ${conf.hostname}`;
    }

    if (conf.type === 'Servidor') {
      const dhcpStartEl = document.getElementById('dhcp-start');
      const dhcpEndEl = document.getElementById('dhcp-end');
      const dhcpMaskEl = document.getElementById('dhcp-mask');
      const dhcpGwEl = document.getElementById('dhcp-gw');
      const dhcpDnsEl = document.getElementById('dhcp-dns');

      const ds = dhcpStartEl.value.trim();
      const de = dhcpEndEl.value.trim();
      const dm = dhcpMaskEl.value.trim() || '255.255.255.0';
      const dg = dhcpGwEl.value.trim();
      const dd = dhcpDnsEl.value.trim();

      let sInvalid = false;
      if (document.getElementById('srv-dhcp-enable').checked) {
        if (!isValidIPv4(ds)) { dhcpStartEl.classList.add('invalid'); sInvalid = true; }
        if (!isValidIPv4(de)) { dhcpEndEl.classList.add('invalid'); sInvalid = true; }
        if (!isValidMask(dm)) { dhcpMaskEl.classList.add('invalid'); sInvalid = true; }
        if (dg && !isValidIPv4(dg)) { dhcpGwEl.classList.add('invalid'); sInvalid = true; }
        if (dd && !isValidIPv4(dd)) { dhcpDnsEl.classList.add('invalid'); sInvalid = true; }
        if (sInvalid) {
          switchTab('tab-services');
          showToast('Revisa el rango/parámetros DHCP', 'error');
          return;
        }
      }

      conf.dhcpEnabled = document.getElementById('srv-dhcp-enable').checked;
      conf.dhcpPoolStart = ds || '192.168.1.100';
      conf.dhcpPoolEnd = de || '192.168.1.200';
      conf.dhcpMask = dm;
      conf.dhcpGateway = dg;
      conf.dhcpDns = dd;
      conf.dnsEnabled = document.getElementById('srv-dns-enable').checked;
    }

    global.NetCanvas.updateNodeVisual(group);
    global.NetCanvas.updateConnections();
    syncCliView(conf);
    pushHistory();
    log(`Configuración guardada: ${conf.hostname}`, 'ok');
    showToast('Cambios guardados', 'ok');
    closeModal('config-modal');
  }

  /* -------------------- DHCP & DNS Actions -------------------- */

  function requestDHCP() {
    const group = global.NetState.state.activeConfigGroup;
    if (!group) return;
    const res = global.NetSim.simulateDhcpRequest(group);
    if (res.success) {
      document.getElementById('node-ip').value = res.ip;
      document.getElementById('node-mask').value = res.mask;
      document.getElementById('node-gw').value = res.gw || '';
      document.getElementById('node-dns').value = res.dns || '';
      global.NetState.log(res.message, 'ok');
      global.NetState.showToast(`IP asignada: ${res.ip}`, 'ok');
    } else {
      global.NetState.log(res.message, 'warn');
      global.NetState.showToast(res.message, 'warn', 3500);
    }
  }

  function addDnsRecord() {
    const group = global.NetState.state.activeConfigGroup;
    if (!group) return;
    const conf = group.attrs.netConfig;
    const domEl = document.getElementById('dns-domain');
    const ipEl = document.getElementById('dns-target-ip');
    const domain = domEl.value.trim().toLowerCase();
    const ip = ipEl.value.trim();

    if (!domain || !/^[a-z0-9.-]+$/.test(domain)) {
      domEl.classList.add('invalid');
      global.NetState.showToast('Escribe un dominio válido (ej. cisco.local)', 'error');
      return;
    }
    if (!global.NetState.isValidIPv4(ip)) {
      ipEl.classList.add('invalid');
      global.NetState.showToast('Escribe una IP destino válida', 'error');
      return;
    }
    if (!conf.dnsRecords) conf.dnsRecords = {};
    conf.dnsRecords[domain] = ip;
    domEl.value = '';
    ipEl.value = '';
    renderDnsRecords(conf);
    global.NetState.log(`DNS agregado en ${conf.hostname}: ${domain} → ${ip}`, 'ok');
    global.NetState.pushHistory();
  }

  function renderDnsRecords(conf) {
    const container = document.getElementById('dns-records-list');
    if (!container) return;
    container.innerHTML = '';
    const recs = conf.dnsRecords || {};
    const keys = Object.keys(recs);
    if (keys.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'record-empty';
      empty.textContent = 'Sin registros DNS configurados.';
      container.appendChild(empty);
      return;
    }
    keys.forEach(domain => {
      const item = document.createElement('div');
      item.className = 'record-item';
      const span = document.createElement('span');
      span.textContent = `${domain}  →  ${recs[domain]}`;
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'mini-btn';
      del.textContent = 'Quitar';
      del.addEventListener('click', () => {
        delete conf.dnsRecords[domain];
        renderDnsRecords(conf);
        global.NetState.pushHistory();
      });
      item.appendChild(span);
      item.appendChild(del);
      container.appendChild(item);
    });
  }

  function renderDhcpLeases(conf) {
    const container = document.getElementById('dhcp-leases-list');
    if (!container) return;
    container.innerHTML = '';
    const leases = conf.dhcpLeases || {};
    const keys = Object.keys(leases);
    if (keys.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'record-empty';
      empty.textContent = 'Sin concesiones DHCP activas.';
      container.appendChild(empty);
      return;
    }
    keys.forEach(mac => {
      const item = document.createElement('div');
      item.className = 'record-item';
      const span = document.createElement('span');
      span.textContent = `${leases[mac]}  (${mac})`;
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'mini-btn';
      del.textContent = 'Liberar';
      del.addEventListener('click', () => {
        delete conf.dhcpLeases[mac];
        renderDhcpLeases(conf);
        global.NetState.pushHistory();
      });
      item.appendChild(span);
      item.appendChild(del);
      container.appendChild(item);
    });
  }

  function quickPingFromUI() {
    const group = global.NetState.state.activeConfigGroup;
    if (!group) return;
    const target = document.getElementById('ping-target-input').value.trim();
    if (!target) {
      global.NetState.showToast('Escribe una IP o dominio para hacer ping', 'warn');
      return;
    }
    const res = global.NetSim.simulatePing(group, target);
    if (res.success) {
      const label = res.queriedDomain ? `${res.queriedDomain} (${res.resolvedIp})` : res.resolvedIp;
      global.NetState.log(`PING OK: ${group.attrs.netConfig.hostname} → ${label}`, 'ok');
      global.NetState.showToast(`Ping OK hacia ${label}`, 'ok');
    } else {
      global.NetState.log(`PING FALLO: ${group.attrs.netConfig.hostname} → ${target} · ${res.message}`, 'error');
      global.NetState.showToast(res.message, 'error', 3600);
    }
  }

  /* -------------------- Cable Picker Modal -------------------- */

  function openCableModal(nodeA, nodeB) {
    const { getFreePorts, inferCableType, showToast } = global.NetState;
    const freeA = getFreePorts(nodeA);
    const freeB = getFreePorts(nodeB);
    if (freeA.length === 0 || freeB.length === 0) {
      showToast('Uno de los equipos no tiene puertos libres', 'warn');
      return;
    }
    global.NetState.state.pendingCable = { nodeA, nodeB };
    document.getElementById('cable-label-a').textContent = `Puerto en ${nodeA.attrs.netConfig.hostname}`;
    document.getElementById('cable-label-b').textContent = `Puerto en ${nodeB.attrs.netConfig.hostname}`;

    const selA = document.getElementById('cable-port-a');
    const selB = document.getElementById('cable-port-b');
    selA.innerHTML = '';
    selB.innerHTML = '';
    freeA.forEach(p => {
      const o = document.createElement('option');
      o.value = p; o.textContent = p;
      selA.appendChild(o);
    });
    freeB.forEach(p => {
      const o = document.createElement('option');
      o.value = p; o.textContent = p;
      selB.appendChild(o);
    });

    const suggested = inferCableType(nodeA, freeA[0], nodeB, freeB[0]);
    document.getElementById('cable-type-select').value = suggested;
    openModal('cable-modal');
  }

  function confirmCableModal() {
    const pending = global.NetState.state.pendingCable;
    if (!pending) return;
    const portA = document.getElementById('cable-port-a').value;
    const portB = document.getElementById('cable-port-b').value;
    const cableType = document.getElementById('cable-type-select').value;
    global.NetCanvas.createCable(pending.nodeA, pending.nodeB, { portA, portB, cableType });
    global.NetState.state.pendingCable = null;
    closeModal('cable-modal');
  }

  /* -------------------- Custom Note Modal (No native prompt()) -------------------- */

  function openNoteModal(existingGroup) {
    global.NetState.state.activeNoteGroup = existingGroup || null;
    const input = document.getElementById('note-text-input');
    const colorSel = document.getElementById('note-color-select');
    const delBtn = document.getElementById('btn-delete-note');

    if (existingGroup) {
      document.getElementById('note-modal-title').textContent = 'Editar Nota';
      input.value = existingGroup.attrs.noteText || '';
      colorSel.value = existingGroup.attrs.noteColor || '#fde68a';
      delBtn.style.display = 'inline-flex';
    } else {
      document.getElementById('note-modal-title').textContent = 'Nueva Nota de Red';
      input.value = 'Red LAN 192.168.1.0/24';
      colorSel.value = '#fde68a';
      delBtn.style.display = 'none';
    }
    closeSidebar();
    openModal('note-modal');
    setTimeout(() => { input.focus(); input.select(); }, 50);
  }

  function saveNoteModal() {
    const text = document.getElementById('note-text-input').value.trim();
    const color = document.getElementById('note-color-select').value;
    if (!text) {
      global.NetState.showToast('La nota no puede estar vacía', 'warn');
      return;
    }
    const existing = global.NetState.state.activeNoteGroup;
    if (existing) {
      global.NetCanvas.updateNoteObject(existing, text, color);
      global.NetState.showToast('Nota actualizada', 'ok');
    } else {
      global.NetCanvas.addNoteObject({ text, color });
    }
    global.NetState.state.activeNoteGroup = null;
    closeModal('note-modal');
  }

  function deleteActiveNote() {
    const existing = global.NetState.state.activeNoteGroup;
    if (existing) {
      global.NetCanvas.deleteNote(existing);
      global.NetState.state.activeNoteGroup = null;
    }
    closeModal('note-modal');
  }

  /* -------------------- Templates Modal -------------------- */

  function renderTemplatesList() {
    const container = document.getElementById('templates-list');
    if (!container) return;
    container.innerHTML = '';
    global.NetStorage.TEMPLATES.forEach(tpl => {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'template-card';
      const title = document.createElement('strong');
      title.textContent = tpl.title;
      const desc = document.createElement('span');
      desc.textContent = tpl.description;
      card.appendChild(title);
      card.appendChild(desc);
      card.addEventListener('click', () => {
        global.NetStorage.loadTemplate(tpl.id);
        closeModal('templates-modal');
        closeSidebar();
      });
      container.appendChild(card);
    });
  }

  function addDeviceFromUI(type) {
    global.NetCanvas.addDevice(type);
    closeSidebar();
  }

  function clearAllConfirm() {
    if (global.NetState.state.nodes.length === 0 && global.NetState.state.notes.length === 0) return;
    openModal('clear-modal');
  }

  function confirmClearAll() {
    global.NetStorage.clearWorkspace();
    closeModal('clear-modal');
    closeSidebar();
    global.NetState.showToast('Lienzo limpiado', 'info');
  }

  global.NetApp = {
    init,
    toggleSidebar,
    closeSidebar,
    setMode,
    updateModeIndicator,
    toggleLogHeight,
    clearLog,
    openModal,
    closeModal,
    switchTab,
    openConfigModal,
    runCliFromUI,
    saveInterfacesFromUI,
    saveNodeConfig,
    requestDHCP,
    addDnsRecord,
    quickPingFromUI,
    openCableModal,
    confirmCableModal,
    openNoteModal,
    saveNoteModal,
    deleteActiveNote,
    addDeviceFromUI,
    clearAllConfirm,
    confirmClearAll
  };

  document.addEventListener('DOMContentLoaded', init);
})(window);
