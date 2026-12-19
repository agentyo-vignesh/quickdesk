// Calls the API on the same domain: CloudFront sends /api/* to the internal ALB.
const API = "/api";

const form = document.getElementById("ticket-form");
const msg = document.getElementById("form-msg");
const btn = document.getElementById("submit-btn");
const list = document.getElementById("tickets");
const servedBy = document.getElementById("served-by");
const tpl = document.getElementById("ticket-tpl");
const loginForm = document.getElementById("login-form");
const keyInput = document.getElementById("agent-key");
const logoutBtn = document.getElementById("logout-btn");

// The agent key is kept only for this browser tab (sessionStorage) and sent in a header.
const KEY_NAME = "quickdesk-agent-key";
const agentKey = () => sessionStorage.getItem(KEY_NAME) || "";

async function api(path, options = {}) {
  const res = await fetch(API + path, {
    ...options,
    headers: { "content-type": "application/json", ...(agentKey() && { "x-agent-key": agentKey() }) },
  });
  const by = res.headers.get("x-served-by");
  if (by) servedBy.textContent = `Last response served by ${by}`;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body.errors || [`HTTP ${res.status}`]).join(", "));
  return body;
}

// Build each ticket with textContent only, so ticket text can never inject HTML.
function renderTickets(tickets) {
  list.replaceChildren();
  if (!tickets.length) {
    list.innerHTML = '<p class="muted">No tickets yet.</p>';
    return;
  }
  for (const t of tickets) {
    const node = tpl.content.cloneNode(true);
    node.querySelector(".id").textContent = `#${t.id}`;
    node.querySelector(".subject").textContent = t.subject;
    const cat = node.querySelector(".category");
    cat.textContent = t.category;
    cat.dataset.value = t.category;
    const pri = node.querySelector(".priority");
    pri.textContent = t.priority;
    pri.dataset.value = t.priority;
    node.querySelector(".meta").textContent =
      `${t.name} · ${t.email} · ${new Date(t.created_at).toLocaleString()}` +
      (t.ai_status === "failed" ? " · AI triage failed, defaults used" : "");
    node.querySelector(".description").textContent = t.description;
    node.querySelector(".reply").textContent = t.reply_draft || "No draft (AI triage failed).";
    const select = node.querySelector(".status");
    select.value = t.status;
    select.addEventListener("change", async () => {
      try {
        await api(`/tickets/${t.id}`, { method: "PATCH", body: JSON.stringify({ status: select.value }) });
      } catch (err) {
        alertInline(`Could not update #${t.id}: ${err.message}`);
        select.value = t.status;
      }
    });
    list.appendChild(node);
  }
}

function alertInline(text) {
  msg.textContent = text;
  msg.className = "error";
}

function showMessage(text, className = "muted") {
  list.replaceChildren();
  const p = document.createElement("p");
  p.className = className;
  p.textContent = text;
  list.appendChild(p);
}

function setLocked(locked) {
  keyInput.parentElement.hidden = !locked;
  loginForm.querySelector("button[type=submit]").hidden = !locked;
  logoutBtn.hidden = locked;
  if (locked) showMessage("Enter the agent key to see tickets.");
}

async function loadTickets() {
  if (!agentKey()) return setLocked(true);
  try {
    renderTickets(await api("/tickets"));
  } catch (err) {
    if (err.message === "agent key required") {
      sessionStorage.removeItem(KEY_NAME);
      setLocked(true);
      return showMessage("Wrong agent key. Try again.", "error");
    }
    showMessage(`Could not load tickets: ${err.message}`, "error");
  }
}

loginForm.addEventListener("submit", (e) => {
  e.preventDefault();
  sessionStorage.setItem(KEY_NAME, keyInput.value.trim());
  keyInput.value = "";
  setLocked(false);
  loadTickets();
});

logoutBtn.addEventListener("click", () => {
  sessionStorage.removeItem(KEY_NAME);
  setLocked(true);
});

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(form));
  const missing = ["name", "email", "subject", "description"].filter((k) => !String(data[k] || "").trim());
  if (missing.length) return alertInline(`Please fill in: ${missing.join(", ")}`);

  btn.disabled = true;
  msg.className = "";
  msg.textContent = "Submitting… AI is triaging your ticket.";
  try {
    const t = await api("/tickets", { method: "POST", body: JSON.stringify(data) });
    msg.className = "ok";
    msg.textContent = `Ticket #${t.id} created · ${t.category} · ${t.priority} priority`;
    form.reset();
    if (agentKey()) loadTickets();
  } catch (err) {
    alertInline(err.message);
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("refresh-btn").addEventListener("click", loadTickets);
setLocked(!agentKey());
loadTickets();
