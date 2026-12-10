(() => {
  'use strict';

  // Track Lobby context so EXIT returns directly to the Party Lobby
  const sp = new URLSearchParams(window.location.search);
  const urlLobby = (sp.get('lobby') || '').toUpperCase().trim();
  const urlNick = (sp.get('nick') || '').trim();
  if (urlLobby) {
    sessionStorage.setItem('pixel_lobby_code', urlLobby);
    if (urlNick) sessionStorage.setItem('pixel_lobby_nick', urlNick);
  } else if (!sp.get('room')) {
    sessionStorage.removeItem('pixel_lobby_code');
  }

  function exitToHub() {
    const lCode = sessionStorage.getItem('pixel_lobby_code') || '';
    const lNick = sessionStorage.getItem('pixel_lobby_nick') || 'PLAYER';
    if (lCode) {
      window.location.href = `/?lobby=${encodeURIComponent(lCode)}&nick=${encodeURIComponent(lNick)}`;
    } else {
      window.location.href = '/';
    }
  }
  window.__exitToHub = exitToHub;

  // Wrap WebSocket to observe game room connection & REMATCH_* events
  const OrigWS = window.WebSocket;
  window.__activeGameWS = null;
  window.__isOnlineRoomActive = false;

  window.WebSocket = function(url, protocols) {
    const ws = protocols ? new OrigWS(url, protocols) : new OrigWS(url);
    window.__activeGameWS = ws;

    const origSend = ws.send.bind(ws);
    ws.send = function(data) {
      try {
        const obj = JSON.parse(data);
        if (obj && (obj.type === 'CREATE' || obj.type === 'JOIN' || obj.type === 'START_GAME')) {
          window.__isOnlineRoomActive = true;
        }
      } catch (_) {}
      return origSend(data);
    };

    ws.addEventListener('close', () => {
      if (window.__activeGameWS === ws) window.__isOnlineRoomActive = false;
    });

    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch (_) { return; }
      if (!msg || !msg.type) return;

      if (msg.type === 'REMATCH_WAITING') {
        showRematchStatus(`⏳ Waiting for players (${msg.count}/${msg.needed})...`);
      } else if (msg.type === 'REMATCH_OFFER') {
        showRematchOffer(msg.requesterNick || 'PLAYER');
      } else if (msg.type === 'REMATCH_PROGRESS') {
        showRematchStatus(`✅ ${msg.byNick || 'Player'} accepted (${msg.count}/${msg.needed})`);
      } else if (msg.type === 'REMATCH_DECLINED') {
        hideRematchOffer();
        showRematchStatus(`❌ ${msg.byNick || 'Player'} declined rematch.`);
      } else if (msg.type === 'START_GAME' || msg.type === 'SPECTATE_START') {
        hideRematchOffer();
        showRematchStatus('');
        const wm = document.getElementById('winnerModal');
        if (wm) wm.classList.remove('open');
      }
    });

    return ws;
  };
  window.WebSocket.prototype = OrigWS.prototype;
  window.WebSocket.CONNECTING = OrigWS.CONNECTING;
  window.WebSocket.OPEN = OrigWS.OPEN;
  window.WebSocket.CLOSING = OrigWS.CLOSING;
  window.WebSocket.CLOSED = OrigWS.CLOSED;

  function ensureRematchUI() {
    const wm = document.getElementById('winnerModal');
    const btnPlay = document.getElementById('btnPlayAgain');
    if (wm && btnPlay && !btnPlay.dataset.rematchUpgraded) {
      btnPlay.dataset.rematchUpgraded = '1';
      btnPlay.textContent = '🔄 REMATCH';

      // Create action row or insert EXIT button next to REMATCH
      const parent = btnPlay.parentElement;
      if (parent && !document.getElementById('btnWinnerExit')) {
        const exitBtn = document.createElement('button');
        exitBtn.id = 'btnWinnerExit';
        exitBtn.className = 'px-btn cyan';
        exitBtn.textContent = '🚪 EXIT';
        exitBtn.style.marginLeft = '8px';
        exitBtn.addEventListener('click', exitToHub);
        btnPlay.insertAdjacentElement('afterend', exitBtn);
      }

      // Status line + Offer box inside winnerModal
      const card = btnPlay.closest('.modal-card') || parent;
      if (card && !document.getElementById('rematchStatusLine')) {
        const st = document.createElement('div');
        st.id = 'rematchStatusLine';
        st.style.cssText = 'margin-top:10px;font-size:11px;color:#ffd036;min-height:16px;text-align:center;';
        card.appendChild(st);
      }

      // Intercept REMATCH click when in an online multiplayer room
      btnPlay.addEventListener('click', (e) => {
        const ws = window.__activeGameWS;
        if (window.__isOnlineRoomActive && ws && ws.readyState === OrigWS.OPEN) {
          e.preventDefault();
          e.stopImmediatePropagation();
          ws.send(JSON.stringify({ type: 'REMATCH_REQUEST' }));
          showRematchStatus('⏳ Sending Rematch request...');
        }
      }, true);
    }

    // Also route Pause Menu Main Menu button back to Lobby if inside a Lobby
    const btnMain = document.getElementById('btnMainMenu');
    if (btnMain && !btnMain.dataset.lobbyHooked) {
      btnMain.dataset.lobbyHooked = '1';
      btnMain.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopImmediatePropagation();
        exitToHub();
      }, true);
    }
  }

  function showRematchStatus(txt) {
    ensureRematchUI();
    const el = document.getElementById('rematchStatusLine');
    if (el) el.textContent = txt;
  }

  function hideRematchOffer() {
    const box = document.getElementById('rematchOfferToast');
    if (box) box.remove();
  }

  function showRematchOffer(requesterNick) {
    ensureRematchUI();
    hideRematchOffer();
    const box = document.createElement('div');
    box.id = 'rematchOfferToast';
    box.style.cssText = [
      'position:fixed', 'left:50%', 'bottom:22px', 'transform:translateX(-50%)',
      'z-index:99999', 'background:rgba(16,12,32,0.96)', 'border:2px solid #ffd036',
      'box-shadow:0 0 28px rgba(255,208,54,0.45)', 'border-radius:14px',
      'padding:14px 18px', 'display:flex', 'flex-direction:column', 'align-items:center',
      'gap:10px', 'min-width:260px', 'max-width:92vw', 'backdrop-filter:blur(12px)',
      'font-family:"Silkscreen",monospace', 'color:#f9f6ee', 'text-align:center'
    ].join(';');

    box.innerHTML = `
      <div style="font-size:12px;color:#ffe680;font-weight:700;">🔄 ${requesterNick} wants a REMATCH!</div>
      <div style="display:flex;gap:10px;width:100%;justify-content:center;">
        <button id="btnRematchYes" class="px-btn gold" style="flex:1;padding:8px 12px;background:linear-gradient(135deg,#10b981,#059669);color:#fff;border:1px solid #6ee7b7;border-radius:8px;cursor:pointer;font-family:inherit;font-weight:700;">✅ YES</button>
        <button id="btnRematchNo" class="px-btn" style="flex:1;padding:8px 12px;background:linear-gradient(135deg,#ef4444,#b91c1c);color:#fff;border:1px solid #fca5a5;border-radius:8px;cursor:pointer;font-family:inherit;font-weight:700;">❌ NO</button>
      </div>
    `;
    document.body.appendChild(box);

    document.getElementById('btnRematchYes').addEventListener('click', () => {
      const ws = window.__activeGameWS;
      if (ws && ws.readyState === OrigWS.OPEN) {
        ws.send(JSON.stringify({ type: 'REMATCH_RESPONSE', accept: true }));
      }
      box.innerHTML = '<div style="font-size:12px;color:#6ee7b7;">✅ Accepted! Starting rematch...</div>';
      setTimeout(hideRematchOffer, 2500);
    });

    document.getElementById('btnRematchNo').addEventListener('click', () => {
      const ws = window.__activeGameWS;
      if (ws && ws.readyState === OrigWS.OPEN) {
        ws.send(JSON.stringify({ type: 'REMATCH_RESPONSE', accept: false }));
      }
      hideRematchOffer();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', ensureRematchUI);
  } else {
    ensureRematchUI();
  }
})();
