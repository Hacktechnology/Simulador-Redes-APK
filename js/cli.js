/* ==========================================================================
   cli.js - Cisco IOS CLI Simulator (Switch & Router) + Host Terminal (PC/SRV)
   Supports: per-device buffers & history (Up/Down), Tab autocomplete, ? help,
             abbreviations, VLANs, trunk/access, ip address, no shutdown,
             static routes, do <cmd>, ping, traceroute, nslookup, DHCP renew
   ========================================================================== */

(function (global) {
  'use strict';

  function getPrompt(conf) {
    if (!conf) return '>';
    if (conf.type === 'PC' || conf.type === 'Servidor') {
      return `${conf.hostname}>`;
    }
    if (conf.cliMode === 'priv') return `${conf.hostname}#`;
    if (conf.cliMode === 'config') return `${conf.hostname}(config)#`;
    if (conf.cliMode === 'config-if') return `${conf.hostname}(config-if)#`;
    if (conf.cliMode === 'config-vlan') return `${conf.hostname}(config-vlan)#`;
    return `${conf.hostname}>`;
  }

  function appendLine(conf, text) {
    conf.cliBuffer = (conf.cliBuffer ? conf.cliBuffer + '\n' : '') + text;
    // Keep buffer bounded
    if (conf.cliBuffer.length > 18000) {
      conf.cliBuffer = conf.cliBuffer.slice(-14000);
    }
  }

  function getAvailableCommands(conf) {
    if (conf.type === 'PC' || conf.type === 'Servidor') {
      const list = ['ipconfig', 'ipconfig /renew', 'ping', 'tracert', 'nslookup', 'arp -a', 'cls', 'help'];
      if (conf.type === 'Servidor') list.push('show dhcp leases', 'show dns records');
      return list;
    }
    if (conf.cliMode === 'user') {
      return ['enable', 'ping', 'traceroute', 'show ip interface brief', 'show vlan brief', 'show version', 'exit'];
    }
    if (conf.cliMode === 'priv') {
      return [
        'configure terminal', 'disable', 'ping', 'traceroute', 'write memory', 'copy running-config startup-config',
        'show running-config', 'show ip interface brief', 'show interfaces', 'show vlan brief',
        'show mac address-table', 'show ip route', 'show version', 'clear mac address-table', 'exit'
      ];
    }
    if (conf.cliMode === 'config') {
      const list = ['hostname', 'interface', 'ip route', 'do', 'exit', 'end'];
      if (conf.type === 'Switch') list.push('vlan', 'ip default-gateway');
      return list;
    }
    if (conf.cliMode === 'config-if') {
      const list = ['ip address', 'no ip address', 'shutdown', 'no shutdown', 'description', 'do', 'exit', 'end'];
      if (conf.type === 'Switch') {
        list.push('switchport mode access', 'switchport mode trunk', 'switchport access vlan', 'switchport trunk allowed vlan');
      }
      return list;
    }
    if (conf.cliMode === 'config-vlan') {
      return ['name', 'exit', 'end'];
    }
    return [];
  }

  function autocomplete(conf, currentInput) {
    const val = (currentInput || '').trimStart().toLowerCase();
    if (!val) return currentInput;
    const cmds = getAvailableCommands(conf);
    const matches = cmds.filter(c => c.toLowerCase().startsWith(val));
    if (matches.length === 1) return matches[0] + ' ';
    if (matches.length > 1) {
      // Find longest common prefix
      let prefix = matches[0];
      for (let i = 1; i < matches.length; i++) {
        while (!matches[i].toLowerCase().startsWith(prefix.toLowerCase()) && prefix.length > 0) {
          prefix = prefix.slice(0, -1);
        }
      }
      if (prefix.length > val.length) return prefix;
    }
    return currentInput;
  }

  /* -------------------- Formatters for "show" commands -------------------- */

  function formatShowIpIntBrief(conf) {
    const lines = ['Interface       IP-Address      OK? Method Status               Protocol'];
    Object.keys(conf.interfaces).forEach(name => {
      const iface = conf.interfaces[name];
      const ip = iface.ip || 'unassigned';
      const st = iface.status === 'down' ? 'admin down' : 'up';
      const proto = iface.status === 'down' ? 'down' : 'up';
      lines.push(
        name.padEnd(16) +
        ip.padEnd(16) +
        'YES manual ' +
        st.padEnd(21) +
        proto
      );
    });
    return lines.join('\n');
  }

  function formatShowInterfaces(conf) {
    const out = [];
    Object.keys(conf.interfaces).forEach(name => {
      const iface = conf.interfaces[name];
      const st = iface.status === 'down' ? 'administratively down, line protocol is down' : 'up, line protocol is up';
      out.push(`${name} is ${st}`);
      if (iface.description) out.push(`  Description: ${iface.description}`);
      if (iface.ip) out.push(`  Internet address is ${iface.ip}/${global.NetState.maskToPrefix(iface.mask || '255.255.255.0')}`);
      if (conf.type === 'Switch' && name !== 'Vlan1') {
        out.push(`  Switchport mode: ${iface.mode || 'access'}${iface.mode === 'trunk' ? ' (allowed: ' + (iface.allowedVlans || 'all') + ')' : ' (VLAN ' + (iface.vlan || 1) + ')'}`);
      }
    });
    return out.join('\n');
  }

  function formatShowVlanBrief(conf, nodeGroup) {
    const lines = [
      'VLAN Name                             Status    Ports',
      '---- -------------------------------- --------- -------------------------------'
    ];
    const vlans = conf.vlans || { 1: 'default' };
    Object.keys(vlans).sort((a, b) => Number(a) - Number(b)).forEach(vid => {
      const ports = Object.keys(conf.interfaces).filter(p =>
        p !== 'Vlan1' && conf.interfaces[p].mode !== 'trunk' && Number(conf.interfaces[p].vlan || 1) === Number(vid)
      );
      lines.push(
        String(vid).padEnd(5) +
        String(vlans[vid]).padEnd(33) +
        'active    ' +
        ports.join(', ')
      );
    });
    if (nodeGroup && conf.type !== 'Switch') {
      return '% Command applies only to Switches.';
    }
    return lines.join('\n');
  }

  function formatShowMacTable(conf) {
    const lines = [
      '          Mac Address Table',
      '-------------------------------------------',
      'Vlan    Mac Address       Type        Ports',
      '----    -----------       ----        -----'
    ];
    const tbl = conf.macTable || {};
    const keys = Object.keys(tbl);
    if (keys.length === 0) {
      lines.push('(vacía — realiza un ping para aprender MACs)');
    } else {
      keys.forEach(mac => {
        const e = tbl[mac];
        lines.push(
          String(e.vlan || 1).padEnd(8) +
          mac.padEnd(18) +
          String(e.type || 'DYNAMIC').padEnd(12) +
          String(e.port || '')
        );
      });
    }
    return lines.join('\n');
  }

  function formatShowIpRoute(conf) {
    const { networkAddress, maskToPrefix, isValidIPv4, isValidMask } = global.NetState;
    const lines = [
      'Codes: C - connected, S - static, S* - candidate default',
      ''
    ];
    Object.keys(conf.interfaces).forEach(name => {
      const iface = conf.interfaces[name];
      if (iface.ip && isValidIPv4(iface.ip) && isValidMask(iface.mask || '255.255.255.0')) {
        const m = iface.mask || '255.255.255.0';
        lines.push(`C    ${networkAddress(iface.ip, m)}/${maskToPrefix(m)} is directly connected, ${name}`);
      }
    });
    (conf.staticRoutes || []).forEach(r => {
      const prefix = maskToPrefix(r.mask);
      const code = r.dest === '0.0.0.0' ? 'S*  ' : 'S   ';
      lines.push(`${code} ${r.dest}/${prefix} [1/0] via ${r.nextHop}`);
    });
    if (conf.gw && conf.type === 'Switch') {
      lines.push(`S*   0.0.0.0/0 [1/0] via ${conf.gw}`);
    }
    if (lines.length === 2) lines.push('(no hay rutas activas)');
    return lines.join('\n');
  }

  function formatRunningConfig(conf) {
    const lines = [
      '!',
      `hostname ${conf.hostname}`,
      '!'
    ];
    if (conf.type === 'Switch') {
      Object.keys(conf.vlans || {}).forEach(vid => {
        if (Number(vid) !== 1) {
          lines.push(`vlan ${vid}`);
          lines.push(` name ${conf.vlans[vid]}`);
          lines.push('!');
        }
      });
    }
    Object.keys(conf.interfaces).forEach(name => {
      const iface = conf.interfaces[name];
      lines.push(`interface ${name}`);
      if (iface.description) lines.push(` description ${iface.description}`);
      if (iface.ip) lines.push(` ip address ${iface.ip} ${iface.mask || '255.255.255.0'}`);
      else if (conf.type === 'Router' || name === 'Vlan1') lines.push(' no ip address');
      if (conf.type === 'Switch' && name !== 'Vlan1') {
        lines.push(` switchport mode ${iface.mode || 'access'}`);
        if (iface.mode === 'trunk') {
          if (iface.allowedVlans && iface.allowedVlans !== 'all') {
            lines.push(` switchport trunk allowed vlan ${iface.allowedVlans}`);
          }
        } else if (Number(iface.vlan || 1) !== 1) {
          lines.push(` switchport access vlan ${iface.vlan}`);
        }
      }
      if (iface.status === 'down') lines.push(' shutdown');
      lines.push('!');
    });
    (conf.staticRoutes || []).forEach(r => {
      lines.push(`ip route ${r.dest} ${r.mask} ${r.nextHop}`);
    });
    if (conf.type === 'Switch' && conf.gw) {
      lines.push(`ip default-gateway ${conf.gw}`);
    }
    lines.push('end');
    return lines.join('\n');
  }

  /* -------------------- Execution Engines -------------------- */

  function executeCommand(nodeGroup, rawInput) {
    const conf = nodeGroup.attrs.netConfig;
    const raw = (rawInput || '').trim();
    const promptText = getPrompt(conf);

    if (!raw) {
      appendLine(conf, promptText);
      return;
    }

    appendLine(conf, `${promptText} ${raw}`);

    // Save command history (avoid consecutive duplicates)
    if (!conf.cliHistory) conf.cliHistory = [];
    if (conf.cliHistory[conf.cliHistory.length - 1] !== raw) {
      conf.cliHistory.push(raw);
      if (conf.cliHistory.length > 80) conf.cliHistory.shift();
    }

    if (raw === '?') {
      const help = getAvailableCommands(conf).map(c => '  ' + c).join('\n');
      appendLine(conf, `Comandos disponibles:\n${help}`);
      return;
    }

    if (conf.type === 'PC' || conf.type === 'Servidor') {
      executeHostCommand(nodeGroup, raw);
    } else {
      executeCiscoCommand(nodeGroup, raw);
    }

    global.NetCanvas.updateNodeVisual(nodeGroup);
    global.NetCanvas.updateConnections();
    global.NetState.pushHistory();
  }

  function executeHostCommand(nodeGroup, raw) {
    const conf = nodeGroup.attrs.netConfig;
    const tokens = raw.split(/\s+/);
    const cmd = tokens[0].toLowerCase();

    if (cmd === 'cls' || cmd === 'clear') {
      conf.cliBuffer = global.NetState.getBannerForType(conf.type);
      return;
    }
    if (cmd === 'help') {
      appendLine(conf, getAvailableCommands(conf).map(c => '  ' + c).join('\n'));
      return;
    }
    if (cmd === 'ipconfig' || cmd === 'ifconfig') {
      if (tokens[1] && tokens[1].toLowerCase() === '/renew') {
        if (conf.type !== 'PC') {
          appendLine(conf, 'El servidor utiliza IP estática.');
          return;
        }
        const dhcp = global.NetSim.simulateDhcpRequest(nodeGroup);
        if (dhcp.success) {
          appendLine(conf, `DHCP DISCOVER -> OFFER -> REQUEST -> ACK\n  Servidor: ${dhcp.serverName} (${dhcp.serverIp})\n  IP: ${dhcp.ip}\n  Máscara: ${dhcp.mask}\n  Gateway: ${dhcp.gw || '(ninguno)'}\n  DNS: ${dhcp.dns || '(ninguno)'}`);
          global.NetState.log(`DHCP en ${conf.hostname}: asignada ${dhcp.ip} por ${dhcp.serverName}`, 'ok');
        } else {
          appendLine(conf, `Error DHCP: ${dhcp.message}`);
          global.NetState.log(dhcp.message, 'warn');
        }
        return;
      }
      appendLine(conf, [
        `Adaptador Ethernet Eth0 (${conf.hostname}):`,
        `  Dirección física (MAC): ${conf.mac}`,
        `  Dirección IPv4 . . . .: ${conf.ip || '(sin asignar)'}`,
        `  Máscara de subred  . .: ${conf.mask || '255.255.255.0'}`,
        `  Puerta de enlace . . .: ${conf.gw || '(ninguna)'}`,
        `  Servidor DNS . . . . .: ${conf.dns || '(ninguno)'}`
      ].join('\n'));
      return;
    }
    if (cmd === 'ping') {
      const target = tokens[1];
      if (!target) { appendLine(conf, 'Uso: ping <IP o dominio>'); return; }
      const res = global.NetSim.simulatePing(nodeGroup, target);
      if (res.queriedDomain) {
        appendLine(conf, `Haciendo ping a ${res.queriedDomain} [${res.resolvedIp}] (DNS: ${res.dnsInfo.serverName}):`);
      } else {
        appendLine(conf, `Haciendo ping a ${target} con 32 bytes de datos:`);
      }
      if (res.success) {
        res.rttList.slice(0, 4).forEach(rtt => {
          appendLine(conf, `Respuesta desde ${res.resolvedIp}: bytes=32 tiempo=${rtt}ms TTL=64`);
        });
        appendLine(conf, `\nEstadísticas: Enviados=4, Recibidos=4, Perdidos=0 (0% perdidos)`);
        global.NetState.log(`PING OK: ${conf.hostname} → ${target} (${res.resolvedIp})`, 'ok');
      } else {
        appendLine(conf, `Tiempo de espera agotado para esta solicitud.\nMotivo: ${res.message}`);
        global.NetState.log(`PING FALLO: ${conf.hostname} → ${target} (${res.message})`, 'error');
      }
      return;
    }
    if (cmd === 'tracert' || cmd === 'traceroute') {
      const target = tokens[1];
      if (!target) { appendLine(conf, 'Uso: tracert <IP o dominio>'); return; }
      const tr = global.NetSim.simulateTraceroute(nodeGroup, target);
      appendLine(conf, tr.lines.join('\n'));
      return;
    }
    if (cmd === 'nslookup') {
      const domain = tokens[1];
      if (!domain) { appendLine(conf, 'Uso: nslookup <dominio>'); return; }
      const dns = global.NetSim.simulateDnsLookup(nodeGroup, domain);
      if (dns.success) {
        appendLine(conf, `Servidor:  ${dns.serverName || 'local'}\nAddress:   ${dns.serverIp || dns.ip}\n\nNombre:    ${dns.domain || domain}\nAddress:   ${dns.ip}`);
      } else {
        appendLine(conf, `*** ${dns.message}`);
      }
      return;
    }
    if (cmd === 'arp') {
      const lines = ['Dirección IP        Dirección física      Tipo'];
      global.NetState.state.nodes.forEach(n => {
        if (n === nodeGroup) return;
        const pip = global.NetState.getPrimaryIp(n.attrs.netConfig);
        if (pip) {
          lines.push(pip.padEnd(20) + (n.attrs.netConfig.mac || '').padEnd(22) + 'dinámico');
        }
      });
      appendLine(conf, lines.join('\n'));
      return;
    }
    if (conf.type === 'Servidor' && cmd === 'show' && tokens[1] === 'dhcp') {
      const leases = conf.dhcpLeases || {};
      const keys = Object.keys(leases);
      if (keys.length === 0) appendLine(conf, 'No hay concesiones DHCP activas.');
      else appendLine(conf, keys.map(mac => `${mac}  ->  ${leases[mac]}`).join('\n'));
      return;
    }
    if (conf.type === 'Servidor' && cmd === 'show' && tokens[1] === 'dns') {
      const recs = conf.dnsRecords || {};
      const keys = Object.keys(recs);
      if (keys.length === 0) appendLine(conf, 'No hay registros DNS.');
      else appendLine(conf, keys.map(d => `${d}  A  ${recs[d]}`).join('\n'));
      return;
    }

    appendLine(conf, `'${cmd}' no se reconoce como comando. Escribe "help".`);
  }

  function executeCiscoCommand(nodeGroup, raw) {
    const conf = nodeGroup.attrs.netConfig;
    const { isValidIPv4, isValidMask, normalizeInterfaceName, log } = global.NetState;
    const tokens = raw.split(/\s+/);
    const cmd = tokens[0].toLowerCase();

    // Global shortcut: do <show/ping/...> from any config mode
    if (cmd === 'do' && conf.cliMode.startsWith('config')) {
      const subCmd = tokens.slice(1).join(' ');
      if (!subCmd) { appendLine(conf, '% Incomplete command.'); return; }
      const savedMode = conf.cliMode;
      conf.cliMode = 'priv';
      executeCiscoCommand(nodeGroup, subCmd);
      conf.cliMode = savedMode;
      return;
    }

    // "end" or Ctrl+Z returns straight to privileged EXEC from config modes
    if ((cmd === 'end' || cmd === '^z') && conf.cliMode.startsWith('config')) {
      conf.cliMode = 'priv';
      conf.selectedInt = '';
      appendLine(conf, '%SYS-5-CONFIG_I: Configured from console by console');
      return;
    }

    // --- USER EXEC MODE (>) ---
    if (conf.cliMode === 'user') {
      if (cmd === 'enable' || cmd === 'en') {
        conf.cliMode = 'priv';
      } else if (cmd === 'ping') {
        handleCiscoPing(nodeGroup, tokens[1]);
      } else if (cmd === 'traceroute' || cmd === 'trace') {
        handleCiscoTraceroute(nodeGroup, tokens[1]);
      } else if (cmd === 'show' || cmd === 'sh') {
        handleShowCommand(nodeGroup, tokens.slice(1), false);
      } else if (cmd === 'exit' || cmd === 'logout') {
        appendLine(conf, 'Sesión cerrada. Escribe "enable" para comenzar.');
      } else {
        appendLine(conf, '% Invalid input detected or command requires Privileged EXEC (enable).');
      }
      return;
    }

    // --- PRIVILEGED EXEC MODE (#) ---
    if (conf.cliMode === 'priv') {
      if ((cmd === 'configure' || cmd === 'conf') && (!tokens[1] || 'terminal'.startsWith(tokens[1].toLowerCase()))) {
        conf.cliMode = 'config';
        appendLine(conf, 'Enter configuration commands, one per line.  End with CNTL/Z.');
      } else if (cmd === 'disable') {
        conf.cliMode = 'user';
      } else if (cmd === 'write' || cmd === 'wr' || (cmd === 'copy' && tokens[1] && tokens[1].toLowerCase().startsWith('run'))) {
        appendLine(conf, 'Building configuration...\n[OK]');
        log(`${conf.hostname}: configuración guardada (startup-config).`, 'ok');
      } else if (cmd === 'ping') {
        handleCiscoPing(nodeGroup, tokens[1]);
      } else if (cmd === 'traceroute' || cmd === 'trace') {
        handleCiscoTraceroute(nodeGroup, tokens[1]);
      } else if (cmd === 'show' || cmd === 'sh') {
        handleShowCommand(nodeGroup, tokens.slice(1), true);
      } else if (cmd === 'clear' && tokens[1] && tokens[1].toLowerCase().startsWith('mac')) {
        conf.macTable = {};
        appendLine(conf, 'MAC address table cleared.');
      } else if (cmd === 'exit') {
        conf.cliMode = 'user';
      } else {
        appendLine(conf, '% Unknown or incomplete command.');
      }
      return;
    }

    // --- GLOBAL CONFIG MODE ((config)#) ---
    if (conf.cliMode === 'config') {
      if (cmd === 'exit') {
        conf.cliMode = 'priv';
      } else if (cmd === 'hostname') {
        if (!tokens[1]) { appendLine(conf, '% Incomplete command.'); return; }
        const newHost = tokens[1].replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24);
        if (!newHost) { appendLine(conf, '% Invalid hostname.'); return; }
        conf.hostname = newHost;
        conf.name = newHost;
        const titleEl = document.getElementById('modal-title');
        if (titleEl && global.NetState.state.activeConfigGroup === nodeGroup) {
          titleEl.textContent = `${conf.type}: ${conf.hostname}`;
        }
        const nameInput = document.getElementById('node-name');
        if (nameInput && global.NetState.state.activeConfigGroup === nodeGroup) {
          nameInput.value = conf.hostname;
        }
        log(`Hostname cambiado a ${conf.hostname}`, 'info');
      } else if (cmd === 'interface' || cmd === 'int') {
        const arg = tokens.slice(1).join('');
        if (!arg) { appendLine(conf, '% Incomplete command.'); return; }
        const resolved = normalizeInterfaceName(conf, arg);
        if (!resolved) {
          appendLine(conf, `% Invalid interface "${tokens.slice(1).join(' ')}". Disponibles: ${Object.keys(conf.interfaces).join(', ')}`);
          return;
        }
        conf.selectedInt = resolved;
        conf.cliMode = 'config-if';
      } else if (cmd === 'vlan' && conf.type === 'Switch') {
        const vid = Number(tokens[1]);
        if (!Number.isInteger(vid) || vid < 1 || vid > 4094) {
          appendLine(conf, '% Invalid VLAN ID (1-4094).');
          return;
        }
        if (!conf.vlans) conf.vlans = { 1: 'default' };
        if (!conf.vlans[vid]) conf.vlans[vid] = `VLAN${String(vid).padStart(4, '0')}`;
        conf.selectedVlan = vid;
        conf.cliMode = 'config-vlan';
      } else if (cmd === 'no' && tokens[1] === 'vlan' && conf.type === 'Switch') {
        const vid = Number(tokens[2]);
        if (vid === 1) appendLine(conf, '% Default VLAN 1 may not be deleted.');
        else if (conf.vlans && conf.vlans[vid]) delete conf.vlans[vid];
      } else if (cmd === 'ip' && tokens[1] && tokens[1].toLowerCase() === 'default-gateway') {
        if (!isValidIPv4(tokens[2])) { appendLine(conf, '% Invalid IP address.'); return; }
        conf.gw = tokens[2];
      } else if (cmd === 'ip' && tokens[1] && tokens[1].toLowerCase() === 'route') {
        const [, , dest, mask, nextHop] = tokens;
        if (!isValidIPv4(dest) || !isValidMask(mask) || !isValidIPv4(nextHop)) {
          appendLine(conf, '% Uso: ip route <red> <máscara> <next-hop>');
          return;
        }
        if (!conf.staticRoutes) conf.staticRoutes = [];
        conf.staticRoutes = conf.staticRoutes.filter(r => !(r.dest === dest && r.mask === mask));
        conf.staticRoutes.push({ dest, mask, nextHop });
        log(`${conf.hostname}: ruta estática ${dest}/${global.NetState.maskToPrefix(mask)} via ${nextHop}`, 'info');
      } else if (cmd === 'no' && tokens[1] === 'ip' && tokens[2] === 'route') {
        const [, , , dest, mask] = tokens;
        conf.staticRoutes = (conf.staticRoutes || []).filter(r => !(r.dest === dest && r.mask === mask));
      } else {
        appendLine(conf, '% Invalid command at global config level. Escribe ? para ayuda.');
      }
      return;
    }

    // --- VLAN CONFIG MODE ((config-vlan)#) ---
    if (conf.cliMode === 'config-vlan') {
      if (cmd === 'exit') {
        conf.cliMode = 'config';
        conf.selectedVlan = null;
      } else if (cmd === 'name') {
        if (!tokens[1]) { appendLine(conf, '% Incomplete command.'); return; }
        conf.vlans[conf.selectedVlan] = tokens.slice(1).join('_');
      } else {
        appendLine(conf, '% Invalid command in VLAN config mode.');
      }
      return;
    }

    // --- INTERFACE CONFIG MODE ((config-if)#) ---
    if (conf.cliMode === 'config-if') {
      const iface = conf.interfaces[conf.selectedInt];
      if (!iface) {
        conf.cliMode = 'config';
        return;
      }

      if (cmd === 'exit') {
        conf.cliMode = 'config';
        conf.selectedInt = '';
      } else if (cmd === 'ip' && (tokens[1] === 'address' || tokens[1] === 'add')) {
        const ip = tokens[2];
        const mask = tokens[3];
        if (!isValidIPv4(ip) || !isValidMask(mask)) {
          appendLine(conf, '% Uso: ip address <IP> <máscara>');
          return;
        }
        iface.ip = ip;
        iface.mask = mask;
        if (conf.selectedInt === 'Vlan1' || conf.type !== 'Router') {
          conf.ip = ip;
          conf.mask = mask;
        }
        log(`${conf.hostname} ${conf.selectedInt}: IP ${ip} ${mask}`, 'info');
      } else if (cmd === 'no' && tokens[1] === 'ip' && tokens[2] && tokens[2].startsWith('add')) {
        iface.ip = '';
        iface.mask = '';
        if (conf.selectedInt === 'Vlan1') conf.ip = '';
      } else if (cmd === 'shutdown' || cmd === 'shut' || cmd === 'sh') {
        iface.status = 'down';
        appendLine(conf, `%LINK-5-CHANGED: Interface ${conf.selectedInt}, changed state to administratively down`);
        log(`${conf.hostname} ${conf.selectedInt} -> DOWN`, 'warn');
      } else if (cmd === 'no' && tokens[1] && ('shutdown'.startsWith(tokens[1].toLowerCase()))) {
        iface.status = 'up';
        appendLine(conf, `%LINK-3-UPDOWN: Interface ${conf.selectedInt}, changed state to up`);
        log(`${conf.hostname} ${conf.selectedInt} -> UP`, 'ok');
      } else if (cmd === 'description' || cmd === 'desc') {
        iface.description = tokens.slice(1).join(' ');
      } else if ((cmd === 'switchport' || cmd === 'sw') && conf.type === 'Switch') {
        const sub = (tokens[1] || '').toLowerCase();
        if (sub === 'mode' && (tokens[2] === 'access' || tokens[2] === 'trunk')) {
          iface.mode = tokens[2];
          appendLine(conf, `${conf.selectedInt} configurada en modo ${tokens[2]}.`);
        } else if (sub === 'access' && tokens[2] === 'vlan') {
          const vid = Number(tokens[3]);
          if (!Number.isInteger(vid) || vid < 1 || vid > 4094) {
            appendLine(conf, '% Invalid VLAN ID.');
            return;
          }
          if (!conf.vlans[vid]) {
            conf.vlans[vid] = `VLAN${String(vid).padStart(4, '0')}`;
            appendLine(conf, `% Access VLAN does not exist. Creating vlan ${vid}`);
          }
          iface.mode = 'access';
          iface.vlan = vid;
        } else if (sub === 'trunk' && tokens[2] === 'allowed' && tokens[3] === 'vlan') {
          iface.allowedVlans = tokens.slice(4).join('') || 'all';
        } else {
          appendLine(conf, '% Invalid switchport command.');
        }
      } else {
        appendLine(conf, '% Invalid command in interface config mode. Escribe ? para ayuda.');
      }
    }
  }

  function handleShowCommand(nodeGroup, args, isPriv) {
    const conf = nodeGroup.attrs.netConfig;
    const sub = (args[0] || '').toLowerCase();
    const sub2 = (args[1] || '').toLowerCase();
    const sub3 = (args[2] || '').toLowerCase();

    if (!sub) {
      appendLine(conf, '% Incomplete command.');
      return;
    }
    if ('version'.startsWith(sub)) {
      appendLine(conf, global.NetState.getBannerForType(conf.type));
    } else if ('vlan'.startsWith(sub)) {
      appendLine(conf, formatShowVlanBrief(conf, nodeGroup));
    } else if (sub === 'ip' && sub2 && sub2.startsWith('int')) {
      appendLine(conf, formatShowIpIntBrief(conf));
    } else if (sub === 'ip' && sub2 && 'route'.startsWith(sub2)) {
      appendLine(conf, formatShowIpRoute(conf));
    } else if ('interfaces'.startsWith(sub)) {
      appendLine(conf, formatShowInterfaces(conf));
    } else if ('mac'.startsWith(sub) || sub === 'mac-address-table') {
      appendLine(conf, formatShowMacTable(conf));
    } else if (('running-config'.startsWith(sub) || sub === 'run') && isPriv) {
      appendLine(conf, formatRunningConfig(conf));
    } else if (('running-config'.startsWith(sub) || sub === 'run') && !isPriv) {
      appendLine(conf, '% Command requires Privileged EXEC mode (enable).');
    } else if (sub === 'startup-config' && isPriv) {
      appendLine(conf, formatRunningConfig(conf));
    } else {
      appendLine(conf, `% Unknown show command: "show ${args.join(' ')}"`);
    }
  }

  function handleCiscoPing(nodeGroup, target) {
    const conf = nodeGroup.attrs.netConfig;
    if (!target) {
      appendLine(conf, '% Incomplete command. Uso: ping <IP o dominio>');
      return;
    }
    const res = global.NetSim.simulatePing(nodeGroup, target);
    appendLine(conf, 'Type escape sequence to abort.');
    appendLine(conf, `Sending 5, 100-byte ICMP Echos to ${res.resolvedIp || target}, timeout is 2 seconds:`);
    if (res.success) {
      appendLine(conf, '!!!!!');
      const avg = Math.round(res.rttList.reduce((a, b) => a + b, 0) / res.rttList.length);
      appendLine(conf, `Success rate is 100 percent (5/5), round-trip min/avg/max = ${Math.min(...res.rttList)}/${avg}/${Math.max(...res.rttList)} ms`);
      global.NetState.log(`PING OK: ${conf.hostname} → ${target}`, 'ok');
    } else {
      appendLine(conf, '.....');
      appendLine(conf, `Success rate is 0 percent (0/5)\n% ${res.message}`);
      global.NetState.log(`PING FALLO: ${conf.hostname} → ${target} (${res.message})`, 'error');
    }
  }

  function handleCiscoTraceroute(nodeGroup, target) {
    const conf = nodeGroup.attrs.netConfig;
    if (!target) { appendLine(conf, '% Incomplete command.'); return; }
    const tr = global.NetSim.simulateTraceroute(nodeGroup, target);
    appendLine(conf, tr.lines.join('\n'));
  }

  global.NetCLI = {
    getPrompt,
    getAvailableCommands,
    autocomplete,
    executeCommand,
    appendLine
  };
})(window);
