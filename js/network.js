/* ==========================================================================
   network.js - Layer 2/3 simulation engine
   Features: VLAN/trunk checks, port status, L3 routing (connected + static),
             MAC table learning, DHCP DORA pool allocation, DNS & traceroute
   ========================================================================== */

(function (global) {
  'use strict';

  function getNeighbors(nodeGroup) {
    const out = [];
    global.NetState.state.connections.forEach(conn => {
      if (conn.nodeA === nodeGroup) {
        out.push({ neighbor: conn.nodeB, localPort: conn.portA, remotePort: conn.portB, conn });
      } else if (conn.nodeB === nodeGroup) {
        out.push({ neighbor: conn.nodeA, localPort: conn.portB, remotePort: conn.portA, conn });
      }
    });
    return out;
  }

  function isPortUp(nodeGroup, portName) {
    const conf = nodeGroup.attrs.netConfig;
    const iface = conf.interfaces && conf.interfaces[portName];
    return !iface || iface.status !== 'down';
  }

  function getPortVlan(nodeGroup, portName) {
    const conf = nodeGroup.attrs.netConfig;
    if (conf.type !== 'Switch') return null; // Non-switch ports carry untagged traffic
    const iface = conf.interfaces && conf.interfaces[portName];
    if (!iface) return 1;
    if (iface.mode === 'trunk') return 'trunk';
    return Number(iface.vlan || 1);
  }

  function switchAllowsVlan(iface, vlanId) {
    if (!iface) return vlanId === 1;
    if (iface.mode === 'trunk') {
      const allowed = (iface.allowedVlans || 'all').toString().trim().toLowerCase();
      if (allowed === 'all') return true;
      return allowed.split(',').map(s => Number(s.trim())).includes(Number(vlanId));
    }
    return Number(iface.vlan || 1) === Number(vlanId);
  }

  function getNodeIpEntries(nodeGroup) {
    const conf = nodeGroup.attrs.netConfig;
    const entries = [];
    if (conf.type === 'Router') {
      Object.keys(conf.interfaces).forEach(p => {
        const iface = conf.interfaces[p];
        if (iface && iface.ip && global.NetState.isValidIPv4(iface.ip)) {
          entries.push({
            ip: iface.ip,
            mask: iface.mask || '255.255.255.0',
            port: p,
            status: iface.status || 'up'
          });
        }
      });
    } else if (conf.type === 'Switch') {
      const svi = conf.interfaces && conf.interfaces.Vlan1;
      const ip = (svi && svi.ip) || conf.ip;
      if (ip && global.NetState.isValidIPv4(ip)) {
        entries.push({ ip, mask: (svi && svi.mask) || conf.mask || '255.255.255.0', port: 'Vlan1', status: (svi && svi.status) || 'up' });
      }
    } else {
      if (conf.ip && global.NetState.isValidIPv4(conf.ip)) {
        const eth = conf.interfaces && conf.interfaces.Eth0;
        entries.push({ ip: conf.ip, mask: conf.mask || '255.255.255.0', port: 'Eth0', status: (eth && eth.status) || 'up' });
      }
    }
    return entries;
  }

  function findNodeByIp(ip) {
    const nodes = global.NetState.state.nodes;
    for (let i = 0; i < nodes.length; i++) {
      const entries = getNodeIpEntries(nodes[i]);
      const match = entries.find(e => e.ip === ip);
      if (match) return { node: nodes[i], iface: match };
    }
    return null;
  }

  /**
   * Layer 2 BFS traversal from startNode (optionally via startPort) across Switches.
   * Returns a map of visited nodeId -> { node, path, vlan, lastPort, failedReason }
   */
  function exploreL2BroadcastDomain(startNode, options) {
    const opts = options || {};
    const visited = new Map();
    const results = [];

    const initialVlan = opts.vlan || 1;
    const queue = [{
      node: startNode,
      vlan: initialVlan,
      path: [{ nodeId: startNode.id(), nodeName: startNode.attrs.netConfig.hostname, ip: global.NetState.getPrimaryIp(startNode.attrs.netConfig) }]
    }];
    visited.set(`${startNode.id()}:${initialVlan}`, true);

    let sawDownPort = false;
    let sawVlanBlock = false;

    while (queue.length > 0) {
      const curr = queue.shift();
      const neighbors = getNeighbors(curr.node);

      for (let i = 0; i < neighbors.length; i++) {
        const edge = neighbors[i];
        if (opts.onlyFromPort && curr.node === startNode && edge.localPort !== opts.onlyFromPort) {
          continue;
        }
        if (!isPortUp(curr.node, edge.localPort) || !isPortUp(edge.neighbor, edge.remotePort)) {
          sawDownPort = true;
          continue;
        }

        let nextVlan = curr.vlan;
        const currConf = curr.node.attrs.netConfig;
        const nextConf = edge.neighbor.attrs.netConfig;

        // Entering a switch port
        if (currConf.type === 'Switch') {
          const outIf = currConf.interfaces[edge.localPort];
          if (!switchAllowsVlan(outIf, curr.vlan)) {
            sawVlanBlock = true;
            continue;
          }
        }
        if (nextConf.type === 'Switch') {
          const inIf = nextConf.interfaces[edge.remotePort];
          if (currConf.type === 'Switch') {
            const outIf = currConf.interfaces[edge.localPort];
            if (outIf && outIf.mode === 'trunk' && inIf && inIf.mode === 'trunk') {
              if (!switchAllowsVlan(inIf, curr.vlan)) {
                sawVlanBlock = true;
                continue;
              }
            } else if (outIf && outIf.mode === 'access' && inIf && inIf.mode === 'access') {
              if (Number(outIf.vlan || 1) !== Number(inIf.vlan || 1)) {
                sawVlanBlock = true;
                continue;
              }
              nextVlan = Number(inIf.vlan || 1);
            } else if (inIf && inIf.mode === 'access') {
              if (Number(inIf.vlan || 1) !== Number(curr.vlan)) {
                sawVlanBlock = true;
                continue;
              }
              nextVlan = Number(inIf.vlan || 1);
            }
          } else {
            // Host or Router connected directly to switch port
            if (inIf && inIf.mode === 'access') {
              nextVlan = Number(inIf.vlan || 1);
            }
          }
        }

        const key = `${edge.neighbor.id()}:${nextVlan}`;
        if (visited.has(key)) continue;
        visited.set(key, true);

        const nextHopObj = {
          nodeId: edge.neighbor.id(),
          nodeName: nextConf.hostname,
          inPort: edge.remotePort,
          outPort: edge.localPort,
          vlan: nextVlan,
          ip: global.NetState.getPrimaryIp(nextConf)
        };
        const nextPath = curr.path.concat([nextHopObj]);

        results.push({ node: edge.neighbor, path: nextPath, vlan: nextVlan, arrivalPort: edge.remotePort });

        // Only switches flood L2 traffic onward
        if (nextConf.type === 'Switch') {
          queue.push({ node: edge.neighbor, vlan: nextVlan, path: nextPath });
        }
      }
    }

    return { results, sawDownPort, sawVlanBlock };
  }

  function learnMacOnPath(path, srcNode) {
    const srcMac = srcNode.attrs.netConfig.mac;
    if (!srcMac) return;
    for (let i = 1; i < path.length; i++) {
      const hop = path[i];
      const n = global.NetState.findNodeById(hop.nodeId);
      if (n && n.attrs.netConfig.type === 'Switch' && hop.inPort) {
        if (!n.attrs.netConfig.macTable) n.attrs.netConfig.macTable = {};
        n.attrs.netConfig.macTable[srcMac] = {
          vlan: hop.vlan || 1,
          port: hop.inPort,
          type: 'DYNAMIC'
        };
      }
    }
  }

  function findNextHopRoute(routerNode, dstIp) {
    const { sameSubnet, maskToPrefix, isValidIPv4, isValidMask } = global.NetState;
    const conf = routerNode.attrs.netConfig;
    const candidates = [];

    // Connected interfaces
    Object.keys(conf.interfaces).forEach(p => {
      const iface = conf.interfaces[p];
      if (iface && iface.status !== 'down' && isValidIPv4(iface.ip) && isValidMask(iface.mask)) {
        if (sameSubnet(iface.ip, dstIp, iface.mask)) {
          candidates.push({ type: 'connected', prefix: maskToPrefix(iface.mask), port: p, nextHop: dstIp, srcIp: iface.ip, mask: iface.mask });
        }
      }
    });

    // Static routes
    (conf.staticRoutes || []).forEach(r => {
      if (isValidIPv4(r.dest) && isValidMask(r.mask) && sameSubnet(r.dest, dstIp, r.mask)) {
        candidates.push({ type: 'static', prefix: maskToPrefix(r.mask), nextHop: r.nextHop, dest: r.dest, mask: r.mask });
      }
    });

    if (candidates.length === 0) return null;
    // Longest prefix match, connected preferred on tie
    candidates.sort((a, b) => {
      if (b.prefix !== a.prefix) return b.prefix - a.prefix;
      return a.type === 'connected' ? -1 : 1;
    });
    return candidates[0];
  }

  function resolvePath(srcNode, dstIp) {
    const { sameSubnet, isValidIPv4 } = global.NetState;
    const srcConf = srcNode.attrs.netConfig;

    if (!isValidIPv4(dstIp)) {
      return { success: false, reason: 'invalid_ip', message: `Dirección IP inválida: ${dstIp}`, hops: [] };
    }

    const srcEntries = getNodeIpEntries(srcNode);
    if (srcEntries.length === 0) {
      return {
        success: false,
        reason: 'no_ip',
        message: `${srcConf.hostname} no tiene una dirección IP configurada.`,
        hops: []
      };
    }

    // Self ping / loopback
    if (dstIp === '127.0.0.1' || srcEntries.some(e => e.ip === dstIp)) {
      return {
        success: true,
        reason: 'ok',
        message: 'Respuesta local (loopback).',
        hops: [{ nodeId: srcNode.id(), nodeName: srcConf.hostname, ip: dstIp }],
        rttList: [1, 1, 1, 1, 1],
        resolvedIp: dstIp
      };
    }

    let currentNode = srcNode;
    let totalHops = [{ nodeId: srcNode.id(), nodeName: srcConf.hostname, ip: srcEntries[0].ip }];
    const visitedRouters = new Set();
    let maxL3Hops = 16;

    while (maxL3Hops-- > 0) {
      const currConf = currentNode.attrs.netConfig;
      if (visitedRouters.has(currentNode.id())) {
        return {
          success: false,
          reason: 'ttl_exceeded',
          message: 'Bucle de enrutamiento detectado (TTL excedido).',
          hops: totalHops
        };
      }
      visitedRouters.add(currentNode.id());

      let outPort = null;
      let nextHopIp = dstIp;
      let isFinalL2 = false;

      if (currConf.type === 'Router') {
        const route = findNextHopRoute(currentNode, dstIp);
        if (!route) {
          return {
            success: false,
            reason: 'unreachable',
            message: `Destino ${dstIp} inalcanzable desde ${currConf.hostname} (sin ruta).`,
            hops: totalHops
          };
        }
        if (route.type === 'connected') {
          outPort = route.port;
          nextHopIp = dstIp;
          isFinalL2 = true;
        } else {
          nextHopIp = route.nextHop;
          // Find outgoing interface toward nextHopIp
          const connectedNext = findNextHopRoute(currentNode, nextHopIp);
          if (!connectedNext || connectedNext.type !== 'connected') {
            return {
              success: false,
              reason: 'unreachable',
              message: `Next-hop ${nextHopIp} inalcanzable desde ${currConf.hostname}.`,
              hops: totalHops
            };
          }
          outPort = connectedNext.port;
        }
      } else {
        // Host / Server / Switch SVI
        const entry = srcEntries[0];
        if (currentNode !== srcNode) {
          const entries = getNodeIpEntries(currentNode);
          if (entries.length === 0) {
            return { success: false, reason: 'unreachable', message: 'Sin IP en nodo intermedio.', hops: totalHops };
          }
        }
        if (entry.status === 'down') {
          return { success: false, reason: 'port_down', message: `La interfaz ${entry.port} en ${currConf.hostname} está apagada (down).`, hops: totalHops };
        }
        if (sameSubnet(entry.ip, dstIp, entry.mask)) {
          nextHopIp = dstIp;
          isFinalL2 = true;
        } else if (currConf.gw && isValidIPv4(currConf.gw)) {
          nextHopIp = currConf.gw;
        } else {
          return {
            success: false,
            reason: 'no_gateway',
            message: `${dstIp} está en otra subred y ${currConf.hostname} no tiene Default Gateway.`,
            hops: totalHops
          };
        }
      }

      const l2 = exploreL2BroadcastDomain(currentNode, { onlyFromPort: outPort, vlan: 1 });
      const targetInfo = findNodeByIp(nextHopIp);
      if (!targetInfo) {
        return {
          success: false,
          reason: 'unreachable',
          message: `No existe ningún equipo con la IP ${nextHopIp} en la topología.`,
          hops: totalHops
        };
      }

      const reachable = l2.results.find(r => r.node === targetInfo.node);
      if (!reachable) {
        let reason = 'no_link';
        let message = `No hay ruta física desde ${currConf.hostname} hasta ${nextHopIp}.`;
        if (l2.sawVlanBlock) {
          reason = 'vlan_mismatch';
          message = `Bloqueado por VLAN/Trunk entre ${currConf.hostname} y ${targetInfo.node.attrs.netConfig.hostname}.`;
        } else if (l2.sawDownPort) {
          reason = 'port_down';
          message = `Enlace caído (shutdown) en el camino hacia ${nextHopIp}.`;
        }
        return { success: false, reason, message, hops: totalHops };
      }

      // Check destination interface status
      if (targetInfo.iface.status === 'down') {
        return {
          success: false,
          reason: 'port_down',
          message: `La interfaz ${targetInfo.iface.port} en ${targetInfo.node.attrs.netConfig.hostname} está en shutdown.`,
          hops: totalHops.concat(reachable.path.slice(1))
        };
      }

      // Learn MAC on traversed switches
      learnMacOnPath(reachable.path, currentNode);

      // Append segment hops (skip duplicate start node)
      const segHops = reachable.path.slice(1).map((h, i, arr) => {
        if (i === arr.length - 1) return Object.assign({}, h, { ip: nextHopIp });
        return h;
      });
      totalHops = totalHops.concat(segHops);

      if (isFinalL2 || nextHopIp === dstIp) {
        const baseRtt = Math.max(1, totalHops.length - 1);
        const rttList = [0, 1, 2, 3, 4].map(() => baseRtt + Math.floor(Math.random() * 2));
        return {
          success: true,
          reason: 'ok',
          message: `Conectividad OK con ${targetInfo.node.attrs.netConfig.hostname} (${dstIp}).`,
          hops: totalHops,
          rttList,
          resolvedIp: dstIp,
          targetNode: targetInfo.node
        };
      }

      // Otherwise continue routing from the next-hop device
      if (targetInfo.node.attrs.netConfig.type !== 'Router') {
        return {
          success: false,
          reason: 'unreachable',
          message: `El gateway ${nextHopIp} (${targetInfo.node.attrs.netConfig.hostname}) no es un Router.`,
          hops: totalHops
        };
      }
      currentNode = targetInfo.node;
    }

    return {
      success: false,
      reason: 'ttl_exceeded',
      message: 'Tiempo de vida (TTL) excedido.',
      hops: totalHops
    };
  }

  /* -------------------- DNS Resolution -------------------- */

  function simulateDnsLookup(srcNode, hostOrIp) {
    const target = (hostOrIp || '').trim();
    if (!target) {
      return { success: false, reason: 'invalid', message: 'Indica un dominio o dirección IP.' };
    }
    if (global.NetState.isValidIPv4(target)) {
      return { success: true, ip: target, serverName: null, domain: null, hops: [] };
    }
    const conf = srcNode.attrs.netConfig;
    if (!conf.dns || !global.NetState.isValidIPv4(conf.dns)) {
      return { success: false, reason: 'no_dns', message: `${conf.hostname} no tiene configurado un Servidor DNS.` };
    }
    const dnsRoute = resolvePath(srcNode, conf.dns);
    if (!dnsRoute.success) {
      return { success: false, reason: 'dns_unreachable', message: `No se alcanza el servidor DNS ${conf.dns}: ${dnsRoute.message}`, hops: dnsRoute.hops };
    }
    const srvNode = dnsRoute.targetNode;
    const srvConf = srvNode.attrs.netConfig;
    if (!srvConf.dnsEnabled) {
      return { success: false, reason: 'dns_disabled', message: `El servicio DNS está desactivado en ${srvConf.hostname}.`, hops: dnsRoute.hops };
    }
    const records = srvConf.dnsRecords || {};
    const key = Object.keys(records).find(k => k.toLowerCase() === target.toLowerCase());
    if (!key) {
      return { success: false, reason: 'nxdomain', message: `DNS (${srvConf.hostname}): no existe registro para "${target}".`, hops: dnsRoute.hops };
    }
    return {
      success: true,
      ip: records[key],
      domain: key,
      serverName: srvConf.hostname,
      serverIp: conf.dns,
      hops: dnsRoute.hops
    };
  }

  /* -------------------- Smart Ping (supports Domain or IP) -------------------- */

  function simulatePing(srcNode, targetInput) {
    const target = (targetInput || '').trim();
    if (!target) {
      return { success: false, reason: 'invalid', message: 'Uso: ping <IP o dominio>', hops: [] };
    }

    let resolvedIp = target;
    let queriedDomain = null;
    let dnsInfo = null;

    if (!global.NetState.isValidIPv4(target)) {
      const dnsRes = simulateDnsLookup(srcNode, target);
      if (!dnsRes.success) {
        if (dnsRes.hops && dnsRes.hops.length >= 2 && global.NetCanvas) {
          global.NetCanvas.animatePacketPath(dnsRes.hops, { color: '#38bdf8', failed: true });
        }
        return {
          success: false,
          reason: 'dns_fail',
          message: dnsRes.message,
          hops: dnsRes.hops || [],
          queriedDomain: target
        };
      }
      resolvedIp = dnsRes.ip;
      queriedDomain = dnsRes.domain;
      dnsInfo = dnsRes;
    }

    const res = resolvePath(srcNode, resolvedIp);
    res.queriedDomain = queriedDomain;
    res.dnsInfo = dnsInfo;

    if (global.NetCanvas && res.hops && res.hops.length >= 2) {
      global.NetCanvas.animatePacketPath(res.hops, {
        color: res.success ? '#22c55e' : '#ef4444',
        roundTrip: res.success,
        failed: !res.success
      });
    }
    return res;
  }

  /* -------------------- DHCP Client / Server (DORA) -------------------- */

  function simulateDhcpRequest(clientNode) {
    const { ipToInt, intToIp, isValidIPv4, isValidMask } = global.NetState;
    const clientConf = clientNode.attrs.netConfig;

    const l2 = exploreL2BroadcastDomain(clientNode, { vlan: 1 });
    const dhcpCandidate = l2.results.find(r =>
      r.node.attrs.netConfig.type === 'Servidor' && r.node.attrs.netConfig.dhcpEnabled
    );

    if (!dhcpCandidate) {
      let msg = `No se encontró un servidor DHCP activo alcanzable desde ${clientConf.hostname}.`;
      if (l2.sawVlanBlock) msg += ' (Verifica VLAN/Trunk.)';
      else if (l2.sawDownPort) msg += ' (Hay un puerto apagado.)';
      return { success: false, message: msg };
    }

    const srvNode = dhcpCandidate.node;
    const srvConf = srvNode.attrs.netConfig;
    const startInt = ipToInt(srvConf.dhcpPoolStart || '192.168.1.100');
    const endInt = ipToInt(srvConf.dhcpPoolEnd || '192.168.1.200');
    const mask = isValidMask(srvConf.dhcpMask) ? srvConf.dhcpMask : (srvConf.mask || '255.255.255.0');

    if (startInt === null || endInt === null || startInt > endInt) {
      return { success: false, message: `Pool DHCP inválido en ${srvConf.hostname}.` };
    }

    if (!srvConf.dhcpLeases) srvConf.dhcpLeases = {};

    // Collect currently used IPs in the topology to avoid collisions
    const usedIps = new Set();
    global.NetState.state.nodes.forEach(n => {
      if (n === clientNode) return;
      getNodeIpEntries(n).forEach(e => usedIps.add(e.ip));
    });
    if (isValidIPv4(srvConf.dhcpGateway)) usedIps.add(srvConf.dhcpGateway);

    let assignedIp = null;
    // Renew existing lease for this MAC if still inside pool and free
    const existingLease = srvConf.dhcpLeases[clientConf.mac];
    if (existingLease && !usedIps.has(existingLease)) {
      const exInt = ipToInt(existingLease);
      if (exInt !== null && exInt >= startInt && exInt <= endInt) {
        assignedIp = existingLease;
      }
    }

    if (!assignedIp) {
      for (let ipN = startInt; ipN <= endInt; ipN++) {
        const candidate = intToIp(ipN);
        if (!usedIps.has(candidate)) {
          assignedIp = candidate;
          break;
        }
      }
    }

    if (!assignedIp) {
      return { success: false, message: `Pool DHCP agotado en ${srvConf.hostname}.` };
    }

    srvConf.dhcpLeases[clientConf.mac] = assignedIp;
    clientConf.ip = assignedIp;
    clientConf.mask = mask;
    clientConf.gw = isValidIPv4(srvConf.dhcpGateway) ? srvConf.dhcpGateway : (srvConf.gw || '');
    clientConf.dns = isValidIPv4(srvConf.dhcpDns) ? srvConf.dhcpDns : (srvConf.dnsEnabled ? srvConf.ip : '');
    if (clientConf.interfaces && clientConf.interfaces.Eth0) {
      clientConf.interfaces.Eth0.ip = assignedIp;
      clientConf.interfaces.Eth0.mask = mask;
    }

    if (global.NetCanvas) {
      global.NetCanvas.updateNodeVisual(clientNode);
      global.NetCanvas.animatePacketPath(dhcpCandidate.path, { color: '#f59e0b', roundTrip: true });
    }
    global.NetState.pushHistory();

    return {
      success: true,
      ip: assignedIp,
      mask,
      gw: clientConf.gw,
      dns: clientConf.dns,
      serverName: srvConf.hostname,
      serverIp: srvConf.ip,
      hops: dhcpCandidate.path,
      message: `DHCP ACK de ${srvConf.hostname}: ${assignedIp} / ${mask}`
    };
  }

  /* -------------------- Traceroute -------------------- */

  function simulateTraceroute(srcNode, targetInput) {
    const res = simulatePing(srcNode, targetInput);
    const lines = [];
    if (res.queriedDomain) {
      lines.push(`Resolviendo ${res.queriedDomain} -> ${res.resolvedIp} (DNS: ${res.dnsInfo.serverName})`);
    }
    if (!res.hops || res.hops.length <= 1) {
      lines.push(`  1   *   *   *   ${res.message}`);
      return { success: false, lines };
    }
    lines.push(`Trazando ruta hacia ${res.resolvedIp || targetInput} sobre un máximo de 30 saltos:`);
    let hopNum = 1;
    for (let i = 1; i < res.hops.length; i++) {
      const h = res.hops[i];
      const n = global.NetState.findNodeById(h.nodeId);
      const type = n ? n.attrs.netConfig.type : '';
      // Show L3 hops (routers) and final destination
      if (type === 'Router' || i === res.hops.length - 1) {
        const ms = Math.max(1, i);
        lines.push(`  ${String(hopNum).padStart(2, ' ')}    ${ms} ms    ${ms} ms    ${ms + 1} ms  ${h.ip || 'sin-ip'} (${h.nodeName})`);
        hopNum++;
      }
    }
    if (res.success) {
      lines.push('Traza completa.');
    } else {
      lines.push(`  ${String(hopNum).padStart(2, ' ')}    *       *       *     ${res.message}`);
    }
    return { success: res.success, lines };
  }

  global.NetSim = {
    getNeighbors,
    getNodeIpEntries,
    findNodeByIp,
    exploreL2BroadcastDomain,
    resolvePath,
    simulateDnsLookup,
    simulatePing,
    simulateDhcpRequest,
    simulateTraceroute
  };
})(window);
