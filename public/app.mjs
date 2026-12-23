import { pcmVoice, recordVoice } from './voice-audio.mjs';

const app = document.querySelector('#app');
const statusLabels = {
  awaiting_details: 'Needs slot',
  awaiting_confirmation: 'Needs confirmation',
  write_pending: 'TMS pending',
  scheduled: 'Scheduled',
  address_updated: 'Address updated',
  prepaid_pending: 'Payment pending',
  rto_confirmed: 'Return confirmed',
  closed: 'Closed',
  opted_out: 'Opted out'
};
const reasonLabels = {
  CUSTOMER_NOT_REACHABLE: 'Customer unreachable',
  FUTURE_DELIVERY_REQUESTED: 'Later delivery requested',
  ADDRESS_ISSUE: 'Address issue',
  COD_NOT_READY: 'COD not ready',
  CUSTOMER_REFUSED: 'Delivery refused or disputed'
};
const confirmations = { reattempt: 'Confirm booking', address: 'Confirm address', 'payment-mode': 'Confirm prepaid', rto: 'Confirm return' };
const istTime = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit'
});
const istFull = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit'
});
const slotDay = new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function badge(state, reason) {
  const label = state === 'awaiting_details' ? ({ ADDRESS_ISSUE: 'Needs address', COD_NOT_READY: 'Needs payment choice', CUSTOMER_REFUSED: 'Needs disposition' }[reason] ?? 'Needs slot') : statusLabels[state] ?? state;
  return element('span', state === 'write_pending' ? 'tag pending' : 'tag', label);
}

function chatStatus({ state, owner }) {
  if (state === 'opted_out' || state === 'closed') return 'This chat is closed.';
  if (owner === 'ops') return 'A Dellivery operator is handling this conversation.';
  if (state === 'write_pending') return 'Your request is saved. Waiting for the transport system to confirm the update.';
  return '';
}

async function request(path, body) {
  const options = body === undefined ? {} : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
  };
  const response = await fetch(path, options);
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error ?? 'Request failed.');
  return payload;
}

function fallback(title, text, showOps = false) {
  app.replaceChildren();
  const main = element('section', 'fallback');
  main.append(element('h1', '', title), element('p', '', text));
  if (showOps) {
    const link = element('a', 'button', 'Open ops console');
    link.href = '/ops';
    main.append(link);
  }
  app.append(main);
}

async function chat(token) {
  if (!/^[A-Za-z0-9_-]{32}$/.test(token)) {
    fallback('Delivery support', 'Open the chat link shared for your shipment to continue.');
    return;
  }
  document.title = 'Delivery chat · Dellivery';
  document.querySelector('#ops-nav').hidden = true;
  app.innerHTML = `
    <section class="chat-shell">
      <article class="chat" aria-label="Customer chat">
        <header class="chat-head">
          <div><h1>Delivery support</h1><p id="brand" class="subdued"></p></div>
          <div id="state"></div>
        </header>
        <section id="voice-call" class="voice-call" aria-label="Delivery voice call" aria-live="polite" hidden></section>
        <div class="chat-body" id="transcript" role="log" aria-label="Messages"></div>
        <section class="compose" aria-label="Send a message">
          <div id="shortcuts" class="chips"></div>
          <form id="composer">
            <input id="message" aria-label="Message" maxlength="1200" autocomplete="off" placeholder="Type a message…" required>
            <button id="send" type="submit">Send</button>
          </form>
          <p id="chat-status" class="status-message" role="status"></p>
        </section>
      </article>
    </section>`;
  const brand = document.querySelector('#brand');
  const state = document.querySelector('#state');
  const transcript = document.querySelector('#transcript');
  const form = document.querySelector('#composer');
  const input = document.querySelector('#message');
  const sendButton = document.querySelector('#send');
  const choices = document.querySelector('#shortcuts');
  const status = document.querySelector('#chat-status');
  const callPanel = document.querySelector('#voice-call');
  let snapshot;
  let sending = false;
  let voiceBusy = false;
  let callState;
  let speech;
  let recording;
  let capture;
  let voiceFinished = false;
  let version = 0;
  const path = `/api/chat/${token}`;

  function shortcut(text, message) {
    const button = element('button', 'secondary', text);
    button.type = 'button';
    button.addEventListener('click', () => send(message));
    choices.append(button);
  }

  function callButton(label, action, style = '') {
    const button = element('button', style, label);
    button.type = 'button';
    button.addEventListener('click', action);
    return button;
  }

  function renderVoice(call) {
    const nextState = call?.two_way ? `turn:${call.turn}:${call.heard}` : call?.state ?? (voiceFinished ? 'finished' : null);
    if (callState === nextState) return;
    callState = nextState;
    capture?.abort();
    if (!call) {
      if (speech) {
        speech.onend = speech.onerror = null;
        window.speechSynthesis.cancel();
        speech = null;
      }
      callPanel.hidden = !voiceFinished;
      callPanel.replaceChildren(element('strong', '', 'Voice message complete'),
        element('p', '', 'Reply in the chat to continue.'));
      return;
    }
    callPanel.hidden = false;
    if (call.state === 'ringing') {
      const actions = element('div', 'voice-actions');
      actions.append(callButton('Answer voice call', () => voiceAction('answer')),
        callButton('Decline', () => voiceAction('decline'), 'secondary'));
      callPanel.replaceChildren(element('strong', '', 'Incoming call from Dellivery'), actions);
    } else if (call.two_way) {
      const actions = element('div', 'voice-actions');
      const micStatus = element('p', 'status-message');
      micStatus.setAttribute('role', 'status');
      const meter = element('meter');
      meter.setAttribute('aria-label', 'Microphone level');
      meter.max = 1;
      meter.hidden = true;
      const record = callButton('Record reply', () => speakReply(call, record, micStatus, meter));
      record.disabled = !call.heard;
      if (call.heard) micStatus.textContent = 'Wait for the microphone, then speak a short reply in English.';
      actions.append(callButton('Replay prompt', () => playVoice(call), 'secondary'), record,
        callButton('End call', () => {
          capture?.abort();
          void voiceAction('hangup');
        }, 'secondary'));
      if (call.sample_allowed) {
        const clip = element('input');
        clip.type = 'file';
        clip.accept = 'audio/*,.wav';
        clip.setAttribute('aria-label', 'Upload a spoken test reply');
        clip.disabled = !call.heard;
        clip.addEventListener('change', () => {
          if (!capture && clip.files[0]) void sendVoiceAudio(call, () => pcmVoice(clip.files[0]));
        });
        actions.append(clip);
      }
      callPanel.replaceChildren(element('strong', '', 'Delivery reschedule call'), element('p', '', call.text), actions, micStatus, meter);
    } else {
      const actions = element('div', 'voice-actions');
      actions.append(callButton('Play voice message', () => playVoice(call), 'secondary'));
      callPanel.replaceChildren(element('strong', '', 'Dellivery voice message'), element('p', '', call.text), actions);
    }
  }

  function playVoice(call) {
    if (speech || capture) return;
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) {
      status.textContent = 'Voice playback is unavailable. The message is visible above.';
      return;
    }
    const utterance = new SpeechSynthesisUtterance(call.text);
    utterance.lang = call.locale;
    utterance.onend = () => {
      speech = null;
      if (!call.final) void voiceAction(call.two_way ? 'heard' : 'complete', call.turn);
    };
    utterance.onerror = () => {
      speech = null;
      status.textContent = 'Voice playback could not start. You can play the message again or read it above.';
    };
    speech = utterance;
    window.speechSynthesis.speak(utterance);
  }

  async function speakReply(call, button, micStatus, meter) {
    if (capture && recording) return recording.stop();
    if (speech || voiceBusy || capture) return;
    const controller = new AbortController();
    capture = controller;
    button.disabled = true;
    micStatus.textContent = 'Waiting for microphone access…';
    let receivingAudio = false;
    try {
      recording = await recordVoice({
        signal: controller.signal,
        onLevel: level => {
          if (!receivingAudio) {
            receivingAudio = true;
            micStatus.textContent = 'Microphone on. Speak now, then stop recording. You have up to six seconds.';
            button.disabled = false;
          }
          meter.value = level;
        }
      });
      if (controller.signal.aborted) return;
      button.textContent = 'Stop recording';
      micStatus.textContent = 'Starting microphone…';
      meter.value = 0;
      meter.hidden = false;
      const { pcm, heard } = await recording.audio;
      if (controller.signal.aborted) return;
      capture = null;
      button.disabled = true;
      meter.hidden = true;
      micStatus.textContent = 'Checking your reply…';
      await sendVoiceAudio(call, () => pcm, heard ? '' : 'No microphone signal was detected. Check your selected input or reply in chat.');
    } catch (error) {
      if (!controller.signal.aborted) micStatus.textContent = error.message;
    } finally {
      if (capture === controller) capture = null;
      recording = null;
      button.textContent = 'Record reply';
      button.disabled = false;
      meter.hidden = true;
    }
  }

  async function sendVoiceAudio(call, readPcm, inputStatus = '') {
    if (voiceBusy || sending || speech || !snapshot.voice_call?.two_way || snapshot.voice_call.turn !== call.turn) return;
    voiceBusy = true;
    version++;
    status.textContent = 'Checking your voice reply…';
    try {
      const pcm = await readPcm();
      const response = await fetch(`${path}/voice/turn`, {
        method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-voice-turn': String(call.turn) }, body: pcm
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? 'Voice request failed.');
      voiceFinished = !data.voice_call;
      render(data);
      status.textContent = chatStatus(data) || inputStatus;
      if (data.spoken) playVoice({ text: data.spoken, locale: 'en-IN', final: true });
      else if (data.voice_call?.two_way) playVoice(data.voice_call);
    } catch (error) {
      status.textContent = error.message;
    } finally {
      voiceBusy = false;
    }
  }

  async function voiceAction(action, turn) {
    if (voiceBusy || sending) return;
    voiceBusy = true;
    version++;
    try {
      const data = await request(`${path}/voice`, { action, turn });
      if (action === 'complete' || action === 'hangup') voiceFinished = true;
      render(data);
      if (action === 'answer' && data.voice_call?.state === 'answered') playVoice(data.voice_call);
    } catch (error) {
      status.textContent = error.message;
    } finally {
      voiceBusy = false;
    }
  }

  function render(data) {
    const sameMessages = JSON.stringify(data.messages) === JSON.stringify(snapshot?.messages);
    const sameState = data.state === snapshot?.state && data.owner === snapshot?.owner && data.pending_action === snapshot?.pending_action
      && Boolean(data.voice_call?.two_way) === Boolean(snapshot?.voice_call?.two_way)
      && JSON.stringify(data.dates) === JSON.stringify(snapshot?.dates);
    snapshot = data;
    renderVoice(data.voice_call);
    brand.textContent = data.brand + ' shipment';
    if (!sameMessages) {
      const bubbles = data.messages.map(message => {
        const bubble = element('div', `bubble ${message.actor}`);
        const time = element('time', '', istTime.format(new Date(message.time)));
        time.dateTime = message.time;
        bubble.append(element('p', '', message.text), time);
        return bubble;
      });
      transcript.replaceChildren(...bubbles);
      transcript.scrollTop = transcript.scrollHeight;
    }
    if (sameState) return;
    const address = data.reason === 'ADDRESS_ISSUE';
    state.replaceChildren(badge(data.state, data.reason));
    choices.replaceChildren();
    form.hidden = data.state === 'opted_out';
    status.textContent = chatStatus(data);
    if (data.owner === 'ops' || data.voice_call?.two_way) return;
    if (data.state === 'awaiting_details' && data.reason === 'COD_NOT_READY') shortcut('Pay online', 'I want to pay online');
    if (data.state === 'awaiting_details' && data.reason === 'CUSTOMER_REFUSED') shortcut('Return shipment', 'Return it');
    if (data.state === 'awaiting_details' && !address) {
      const date = data.dates[1] ?? data.dates[0];
      if (date) shortcut(`${slotDay.format(new Date(`${date}T00:00:00Z`))} afternoon`, `${date} afternoon`);
    }
    if (data.state === 'awaiting_confirmation') {
      const action = data.pending_action ?? (address ? 'address' : 'reattempt');
      shortcut(confirmations[action], 'Yes');
      const revise = action === 'address' ? 'Edit address' : action === 'reattempt' ? 'Change slot' : 'Change selection';
      shortcut(revise, action === 'address' ? 'Edit address' : 'No');
    }
  }

  async function send(text) {
    if (sending || voiceBusy || !text.trim()) return;
    sending = true;
    voiceFinished = false;
    version++;
    sendButton.disabled = true;
    input.disabled = true;
    status.textContent = 'Sending…';
    try {
      const data = await request(`${path}/messages`, { text });
      input.value = '';
      status.textContent = chatStatus(data);
      render(data);
    } catch (error) {
      status.textContent = error.message;
    } finally {
      sending = false;
      sendButton.disabled = false;
      input.disabled = false;
      if (!form.hidden) input.focus();
    }
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    send(input.value);
  });
  window.addEventListener('pagehide', () => {
    capture?.abort();
    if (snapshot?.voice_call?.two_way) fetch(`${path}/voice`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'hangup' }), keepalive: true
    }).catch(() => {});
  });
  try {
    render(await request(path));
  } catch (error) {
    fallback('Chat unavailable', error.message);
    return;
  }
  setInterval(async () => {
    if (sending || voiceBusy || document.hidden) return;
    const current = version;
    try {
      const data = await request(path);
      if (!sending && !voiceBusy && current === version) render(data);
    } catch {
      // Keep the last readable transcript during a brief outage.
    }
  }, 2500);
}

async function ops() {
  document.title = 'Ops console · Dellivery';
  document.querySelector('#ops-nav').hidden = true;
  app.innerHTML = `
    <section class="ops-shell">
      <header class="ops-head">
        <div><h1>Delivery exceptions</h1><p class="subdued">Sandbox queue · all times in IST</p></div>
        <div class="ops-actions">
          <form class="ops-import" id="import" hidden>
            <input id="awb" aria-label="Shipment AWB" placeholder="Shipment AWB" required>
            <button class="secondary" type="submit">Open case</button>
          </form>
          <button id="demo" hidden type="button">Reschedule demo</button>
          <button id="address-demo" hidden type="button">Address demo</button>
          <button id="prepaid-demo" hidden type="button">Prepaid demo</button>
          <button id="return-demo" hidden type="button">Return demo</button>
          <button id="voice-demo" hidden type="button">Voice demo</button>
          <button id="phone-demo" hidden type="button">Phone test call</button>
        </div>
      </header>
      <p id="ops-status" class="status-message" role="status"></p>
      <dl id="metrics" class="metrics" aria-label="Pilot metrics"></dl>
      <div class="ops-grid">
        <section class="panel" aria-label="Shipment queue">
          <header class="panel-head"><h2>Shipment queue</h2><span id="count" class="subdued"></span></header>
          <div class="filters">
            <input id="search" type="search" aria-label="Search AWB or brand" placeholder="Search AWB or brand">
            <select id="reason" aria-label="Filter by reason"><option value="">All reasons</option></select>
            <select id="disposition" aria-label="Filter by status"><option value="">All statuses</option></select>
            <select id="ownership" aria-label="Filter by ownership">
              <option value="">All owners</option><option value="agent">Agent</option><option value="ops">Ops</option>
            </select>
          </div>
          <div id="queue"><p class="empty">Loading cases…</p></div>
          <nav class="queue-pages" aria-label="Shipment queue pages" hidden>
            <button id="previous-page" class="secondary" type="button">Previous</button>
            <span id="page-label" class="subdued" aria-live="polite"></span>
            <button id="next-page" class="secondary" type="button">Next</button>
          </nav>
        </section>
        <section class="panel" id="timeline" aria-label="Shipment timeline">
          <header class="panel-head"><h2>Shipment timeline</h2></header>
          <p class="empty">Select a shipment to view its timeline.</p>
        </section>
      </div>
    </section>`;
  const queue = document.querySelector('#queue');
  const count = document.querySelector('#count');
  const panel = document.querySelector('#timeline');
  const status = document.querySelector('#ops-status');
  const form = document.querySelector('#import');
  const awb = document.querySelector('#awb');
  const demoButtons = {
    '#demo': { reason_code: 'CUSTOMER_NOT_REACHABLE' }, '#address-demo': { reason_code: 'ADDRESS_ISSUE' },
    '#prepaid-demo': { reason_code: 'COD_NOT_READY' }, '#return-demo': { reason_code: 'CUSTOMER_REFUSED' },
    '#voice-demo': { voice_demo: 'web' }, '#phone-demo': { voice_demo: 'phone' }
  };
  const search = document.querySelector('#search');
  const reason = document.querySelector('#reason');
  const disposition = document.querySelector('#disposition');
  const ownership = document.querySelector('#ownership');
  const metrics = document.querySelector('#metrics');
  const pages = document.querySelector('.queue-pages');
  const previousPage = document.querySelector('#previous-page');
  const nextPage = document.querySelector('#next-page');
  const pageLabel = document.querySelector('#page-label');
  for (const [code, label] of Object.entries(reasonLabels)) reason.add(new Option(label, code));
  for (const [code, label] of Object.entries(statusLabels)) disposition.add(new Option(code === 'awaiting_details' ? 'Needs details' : label, code));
  let cases = [];
  let page = 1;
  let filtersVersion = 0;
  let searchTimer;
  let selected = new URLSearchParams(location.search).get('case');
  let displayedQueue;
  let displayedDetail;
  let creating = false;

  function showQueue() {
    const key = JSON.stringify([selected, cases, page, search.value, reason.value, disposition.value, ownership.value]);
    if (displayedQueue === key) return;
    displayedQueue = key;
    count.textContent = `${cases.length} ${cases.length === 1 ? 'case' : 'cases'}`;
    if (cases.length === 0) {
      const filtered = search.value || reason.value || disposition.value || ownership.value || page > 1;
      queue.replaceChildren(element('p', 'empty', filtered ? 'No matching shipments.' : 'No shipments yet.'));
      return;
    }
    const list = element('ul', 'case-list');
    for (const item of cases) {
      const row = element('li');
      const button = element('button', 'case-row');
      const info = element('span');
      button.type = 'button';
      button.setAttribute('aria-current', item.id === selected ? 'true' : 'false');
      info.append(element('strong', '', item.awb), element('span', 'subdued', `${reasonLabels[item.reason] ?? item.reason} · ${item.owner === 'ops' ? 'Ops' : 'Agent'}`));
      button.append(info, badge(item.state, item.reason));
      button.addEventListener('click', () => {
        select(item.id);
        showQueue();
        loadDetail();
      });
      row.append(button);
      list.append(row);
    }
    queue.replaceChildren(list);
  }

  function select(id) {
    selected = id;
    history.replaceState(null, '', `/ops?case=${encodeURIComponent(id)}`);
  }

  function showDetail(item) {
    const key = JSON.stringify(item);
    if (displayedDetail === key) return;
    displayedDetail = key;
    const header = element('header', 'panel-head');
    const title = element('div');
    title.append(element('h2', '', item.awb), element('p', 'subdued issue', item.brand));
    const link = element('a', 'open-chat', 'Open customer chat ↗');
    link.href = item.chat_path;
    link.target = '_blank';
    link.rel = 'noopener';
    header.append(title, badge(item.state, item.reason), link);
    const controls = element('section', 'operator-controls');
    controls.append(element('p', 'subdued', item.owner === 'ops' ? 'Owned by ops' : 'Owned by agent'));
    if (item.state !== 'opted_out') {
      const toggle = element('button', 'secondary', item.owner === 'ops' ? 'Resume agent' : 'Take over');
      toggle.addEventListener('click', () => changeCase(item.id, 'ownership', { owner: item.owner === 'ops' ? 'agent' : 'ops' }));
      controls.append(toggle);
      if (item.owner === 'ops') {
        const replies = element('select');
        replies.setAttribute('aria-label', 'Operator reply');
        for (const [template, label] of [['checking','I’m checking the shipment'],['chooseSlot','Ask for a slot'],['addressHelp','Ask for address details'],['thanks','Thank the customer']]) {
          replies.add(new Option(label, template));
        }
        const send = element('button', '', 'Send reply');
        send.addEventListener('click', () => changeCase(item.id, 'messages', { template: replies.value }));
        controls.append(replies, send);
      }
    }
    const dialogue = element('details', 'case-dialogue');
    dialogue.append(element('summary', '', 'Conversation'));
    const messages = element('ul');
    for (const message of item.messages) {
      const actor = message.actor === 'customer' ? 'Customer' : message.actor === 'operator' ? 'Operator' : 'Agent';
      const row = element('li');
      row.append(element('strong', '', actor), element('p', '', message.text));
      messages.append(row);
    }
    dialogue.append(messages);
    const list = element('ol', 'event-list');
    for (const entry of item.timeline) {
      const row = element('li');
      const time = element('time', '', istFull.format(new Date(entry.time)));
      time.dateTime = entry.time;
      row.append(time, element('strong', '', entry.event), element('p', 'subdued', entry.detail));
      list.append(row);
    }
    panel.replaceChildren(header, controls, dialogue, list);
  }

  async function changeCase(id, route, body) {
    if (creating) return;
    creating = true;
    try {
      const updated = await request(`/api/ops/cases/${encodeURIComponent(id)}/${route}`, body);
      if (id === selected) showDetail(updated);
      status.textContent = '';
      await refresh();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      creating = false;
    }
  }

  async function loadDetail() {
    if (!selected) return;
    const id = selected;
    try {
      const detail = await request(`/api/ops/cases/${encodeURIComponent(id)}`);
      if (id === selected) showDetail(detail);
    } catch (error) {
      if (id === selected) status.textContent = error.message;
    }
  }

  async function refresh() {
    const version = filtersVersion;
    const query = new URLSearchParams({ q: search.value.trim(), reason: reason.value, state: disposition.value, owner: ownership.value, page: String(page) });
    const data = await request(`/api/ops/cases?${query}`);
    if (version !== filtersVersion) return;
    form.hidden = !data.can_start;
    for (const selector of Object.keys(demoButtons)) document.querySelector(selector).hidden = selector === '#phone-demo' ? !data.can_phone_demo : !data.can_seed;
    if (!selected && data.cases.length) select(data.cases[0].id);
    cases = data.cases;
    previousPage.disabled = data.page === 1;
    nextPage.disabled = !data.has_next;
    pages.hidden = data.page === 1 && !data.has_next;
    pageLabel.textContent = `Page ${data.page}`;
    showQueue();
    const totals = data.metrics;
    const metricValues = [['Contacted', totals.contacted], ['Resolved', totals.resolved],
      ['Verified rescue rate', `${totals.rescue_percent.toFixed(1)}%`],
      ['Median resolution', totals.median_resolution_minutes === null ? '—' : `${Math.round(totals.median_resolution_minutes)} min`],
      ['Cost per rescue', totals.cost_per_rescued_inr === null ? '—' : `₹${totals.cost_per_rescued_inr.toFixed(2)}`]];
    metrics.replaceChildren(...metricValues.map(([label, value]) => {
      const card = element('div');
      card.append(element('dt', '', label), element('dd', '', value));
      return card;
    }));
    await loadDetail();
  }

  async function create(path, body) {
    if (creating) return;
    creating = true;
    for (const selector of Object.keys(demoButtons)) document.querySelector(selector).disabled = true;
    form.querySelector('button').disabled = true;
    status.textContent = 'Opening shipment…';
    try {
      const created = await request(path, body);
      select(created.id);
      showDetail(created);
      awb.value = '';
      await refresh();
      status.textContent = '';
    } catch (error) {
      status.textContent = error.message;
    } finally {
      creating = false;
      for (const selector of Object.keys(demoButtons)) document.querySelector(selector).disabled = false;
      form.querySelector('button').disabled = false;
    }
  }
  for (const [selector, body] of Object.entries(demoButtons)) {
    document.querySelector(selector).addEventListener('click', () => create('/api/ops/demo', body));
  }
  function changePage(number, delay = 0) {
    page = number;
    filtersVersion++;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => refresh().catch(error => { status.textContent = error.message; }), delay);
  }
  search.addEventListener('input', () => changePage(1, 180));
  for (const selectControl of [reason, disposition, ownership]) selectControl.addEventListener('change', () => changePage(1));
  previousPage.addEventListener('click', () => changePage(Math.max(1, page - 1)));
  nextPage.addEventListener('click', () => changePage(page + 1));
  form.addEventListener('submit', event => {
    event.preventDefault();
    create('/api/ops/cases', { awb: awb.value });
  });
  await refresh().catch(error => { status.textContent = error.message; });
  const refreshWhenReady = () => {
    if (!creating) refresh().catch(() => {});
  };
  setInterval(refreshWhenReady, 2500);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refreshWhenReady();
  });
}

if (location.pathname === '/chat') {
  await chat(location.hash.slice(1));
} else if (location.pathname === '/ops') {
  await ops();
} else {
  fallback('Delivery support', 'Open the link shared for your shipment to start a chat.', true);
}
