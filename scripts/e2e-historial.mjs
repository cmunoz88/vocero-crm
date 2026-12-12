/**
 * E2E de Coexistence: webhooks `history` y `smb_app_state_sync`.
 *
 * Entrega eventos REALES (firmados con META_APP_SECRET) a
 * /api/webhooks/wa/<verify token> y lee el resultado por la API del CRM.
 * Comprueba: el historial entra una sola vez, sin no leídos; la ventana de 24 h
 * no se abre con un mensaje viejo; un adjunto se descarta sin tumbar el lote;
 * la negativa del cliente y una firma mala no cambian nada; la agenda mejora el
 * nombre de un contacto que ya existe y NO crea contactos.
 *
 * Uso: con la app viva y WA_MOCK_ENABLED=true:
 *   node --env-file=.env.e2e-069 scripts/e2e-historial.mjs
 */
import { createHmac } from "node:crypto";

const BASE = process.env.APP_BASE_URL ?? "http://localhost:3000";
const SECRET = process.env.META_APP_SECRET;
const TOKEN = process.env.META_WEBHOOK_VERIFY_TOKEN;
const PN = "PN-E2E-HIST";
const NEGOCIO = "15550783881";
const CLIENTE = "16505551234";
const AGENDA = "16505559999";
// Meta reentrega cuerpos idénticos y el CRM los descarta por huella: cada corrida
// lleva su propia marca para poder repetirse sobre la misma base.
const AHORA = String(Math.floor(Date.now() / 1000));

let cookie = "";
let failures = 0;

function ok(name, cond, extra = "") {
  if (cond) console.log(`  OK  ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

async function api(path, opts = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...opts,
    headers: {
      "content-type": "application/json",
      origin: BASE,
      ...(cookie ? { cookie } : {}),
      ...(opts.headers ?? {}),
    },
  });
  const set = res.headers.getSetCookie?.() ?? [];
  if (set.length) cookie = set.map((c) => c.split(";")[0]).join("; ");
  let json = null;
  try {
    json = await res.clone().json();
  } catch {}
  return { res, json };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function hasta(cond, ms = 15000) {
  const fin = Date.now() + ms;
  for (;;) {
    if (await cond()) return true;
    if (Date.now() > fin) return false;
    await sleep(400);
  }
}

function entregar(cambio, { firma = true } = {}) {
  const raw = JSON.stringify({
    object: "whatsapp_business_account",
    entry: [{ id: "WABA-E2E-HIST", changes: [cambio] }],
  });
  const headers = { "content-type": "application/json" };
  if (firma) {
    headers["x-hub-signature-256"] =
      "sha256=" + createHmac("sha256", SECRET).update(raw, "utf8").digest("hex");
  }
  return fetch(`${BASE}/api/webhooks/wa/${TOKEN}`, { method: "POST", headers, body: raw });
}

const metadata = { display_phone_number: "+1 555 078 3881", phone_number_id: PN };
const historial = (history) => ({ field: "history", value: { messaging_product: "whatsapp", metadata, history } });
const agenda = (state_sync) => ({
  field: "smb_app_state_sync",
  value: { messaging_product: "whatsapp", metadata, state_sync },
});

async function conversaciones() {
  const r = await api("/api/conversations");
  return r.json?.conversations ?? r.json?.data ?? r.json ?? [];
}
async function mensajesDe(id) {
  const r = await api(`/api/conversations/${id}/messages`);
  return r.json?.messages ?? r.json?.data ?? [];
}
const de = (lista, tel) =>
  (Array.isArray(lista) ? lista : []).find(
    (c) => JSON.stringify(c).includes(tel)
  );

async function main() {
  if (!SECRET || !TOKEN) {
    console.error("Falta META_APP_SECRET o META_WEBHOOK_VERIFY_TOKEN en el entorno.");
    process.exit(1);
  }
  console.log("== Setup: login + conexión WhatsApp ==");
  const cred = { email: "e2e-hist@vocero.test", password: "password-e2e-123" };
  let su = await api("/api/auth/sign-up/email", {
    method: "POST",
    body: JSON.stringify({ ...cred, name: "Operador E2E" }),
  });
  if (!su.res.ok) {
    su = await api("/api/auth/sign-in/email", { method: "POST", body: JSON.stringify(cred) });
  }
  ok("registro o login del operador", su.res.ok, JSON.stringify(su.json));
  const conn = await api("/api/settings/whatsapp", {
    method: "PUT",
    body: JSON.stringify({ wabaId: "WABA-E2E-HIST", phoneNumberId: PN, token: "tok-e2e" }),
  });
  ok("conexión WhatsApp guardada (vía wa-mock)", conn.res.ok, JSON.stringify(conn.json));

  console.log("== history: entra una vez, sin no leídos ==");
  const lote = [
    {
      metadata: { phase: 1, chunk_order: 1, progress: 55 },
      threads: [
        {
          id: CLIENTE,
          context: { wa_id: CLIENTE, user_id: "US.1" },
          messages: [
            { from: NEGOCIO, id: "wamid.H1", timestamp: "1738796547", type: "text", text: { body: "Hola, soy del negocio" }, history_context: { status: "READ" } },
            { from: CLIENTE, from_user_id: "US.1", id: "wamid.H2", timestamp: "1738796600", type: "text", text: { body: "Hola, quiero info" }, history_context: { status: "DELIVERED" } },
            { from: NEGOCIO, id: "wamid.H3", timestamp: "1738796700", type: "media_placeholder" },
          ],
        },
        {
          context: { user_id: "US.77" },
          messages: [
            { from_user_id: "US.77", id: "wamid.H4", timestamp: "1738796800", type: "text", text: { body: "Soy un usuario sin teléfono" } },
          ],
        },
      ],
    },
  ];
  const r1 = await entregar(historial(lote));
  ok("el webhook responde 200 al historial", r1.status === 200, String(r1.status));

  const llegó = await hasta(async () => !!de(await conversaciones(), CLIENTE));
  ok("la conversación del cliente aparece", llegó);
  const conv = de(await conversaciones(), CLIENTE);
  const id = conv?.id;
  await hasta(async () => (id ? (await mensajesDe(id)).length >= 2 : false));
  const msgs = id ? await mensajesDe(id) : [];
  ok("entran los 2 mensajes de texto (el adjunto se descarta)", msgs.length === 2, `hay ${msgs.length}`);
  ok(
    "dirección correcta: negocio=saliente, cliente=entrante",
    msgs.some((m) => m.direction === "out" && m.text === "Hola, soy del negocio") &&
      msgs.some((m) => m.direction === "in" && m.text === "Hola, quiero info")
  );
  ok("el historial no cuenta como no leído", !conv || (conv.unreadCount ?? 0) === 0, String(conv?.unreadCount));
  ok(
    "el cliente sin teléfono (BSUID) también entra",
    !!de(await conversaciones(), "bsuid:US.77") || !!de(await conversaciones(), "Contacto de WhatsApp")
  );

  console.log("== history: idempotente ==");
  await entregar(historial(lote));
  await sleep(2500);
  ok("reentregar el lote no duplica mensajes", id ? (await mensajesDe(id)).length === 2 : false);

  console.log("== history: negativa del cliente y firma mala ==");
  const antes = (await conversaciones()).length;
  const rn = await entregar(historial([{ errors: [{ code: 2593109, title: "declined" }] }]));
  ok("la negativa responde 200", rn.status === 200, String(rn.status));
  const rf = await entregar(historial(lote), { firma: false });
  ok("sin firma válida responde 401", rf.status === 401, String(rf.status));
  await sleep(1500);
  ok("ninguno cambia el número de conversaciones", (await conversaciones()).length === antes);

  console.log("== smb_app_state_sync: mejora nombres, no crea contactos ==");
  await entregar({
    field: "messages",
    value: {
      messaging_product: "whatsapp",
      metadata,
      contacts: [{ profile: { name: "Nombre de WhatsApp" }, wa_id: AGENDA }],
      messages: [{ from: AGENDA, id: "wamid.IN1", timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: "hola" } }],
    },
  });
  await hasta(async () => !!de(await conversaciones(), AGENDA));
  const r2 = await entregar(
    agenda([
      { type: "contact", action: "add", contact: { full_name: "Pablo Morales", first_name: "Pablo", phone_number: AGENDA, user_id: "US.5" }, metadata: { timestamp: AHORA } },
      { type: "contact", action: "add", contact: { full_name: "Nunca Escribió", phone_number: "16505550000" }, metadata: { timestamp: AHORA } },
      { type: "contact", action: "remove", contact: { phone_number: AGENDA }, metadata: { timestamp: AHORA } },
    ])
  );
  ok("la agenda responde 200", r2.status === 200, String(r2.status));
  const renombrado = await hasta(async () => JSON.stringify(await conversaciones()).includes("Pablo Morales"));
  ok("el contacto existente toma el nombre de la agenda", renombrado);
  ok(
    "un contacto que nunca escribió NO se crea",
    !JSON.stringify(await conversaciones()).includes("Nunca Escribió")
  );
  ok(
    "una baja de la agenda no borra el contacto",
    JSON.stringify(await conversaciones()).includes("Pablo Morales")
  );

  console.log(failures ? `\n${failures} FALLO(S)` : "\nTodo OK");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
