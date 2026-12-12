import { and, eq, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { normalizeMx } from "@/lib/meta/client";
import { publish } from "@/server/events/bus";
import { getCredentialsByPhoneNumberId } from "@/server/whatsapp/credentials";
import {
  BSUID_PREFIX,
  findWhatsappContact,
  getOrCreateContactByIdentity,
  type ResolvedIdentity,
} from "@/server/inbox/identity";
import { getOrCreateConversation } from "@/server/inbox/ingest";
import type {
  WebhookHistoryMessage,
  WebhookHistoryThread,
  WebhookValue,
} from "@/server/inbox/webhook";

/**
 * Coexistence — lo que Meta manda al conectar la app WhatsApp Business de un
 * cliente: el historial de chats (`history`) y su agenda de contactos
 * (`smb_app_state_sync`).
 *
 * Reglas de esta frontera:
 *  - Es historia, no actividad nueva: nada de avisar a la bandeja mensaje por
 *    mensaje, ni de contar no leídos, ni de despertar al cerebro, ni de pausar
 *    la IA, ni de abrir la ventana de 24 h por un mensaje viejo.
 *  - Idempotente: Meta reentrega y un lote puede describir miles de mensajes;
 *    el mismo `wa_message_id` jamás se duplica.
 *  - Solo texto. Los adjuntos del historial llegan como marcadores sin
 *    contenido (o en un webhook aparte, con id de media); descargar cientos de
 *    archivos de golpe no se hace aquí. Se cuentan como descartados.
 *  - La agenda NO crea contactos: solo mejora el nombre de los que ya existen.
 *    Crear uno por cada entrada del teléfono inflaría «contactos nuevos» en
 *    Resultados con gente que nunca escribió.
 */

/** Tamaño de cada INSERT: un lote puede traer miles de mensajes. */
const LOTE_DE_MENSAJES = 500;

type EstadoDeMensaje = "pending" | "sent" | "delivered" | "read" | "failed";

export type MensajeDeHistorial = {
  waMessageId: string;
  direction: "in" | "out";
  text: string;
  status: EstadoDeMensaje;
  timestamp: Date;
};

export type HiloDeHistorial = {
  identidad: ResolvedIdentity;
  mensajes: MensajeDeHistorial[];
};

export type PlanDeHistorial = {
  hilos: HiloDeHistorial[];
  /** Mensajes que no se guardan (adjuntos, tipos sin texto, hilos sin identidad). */
  descartados: number;
  /** Último `progress` informado por Meta (0–100), si lo hubo. */
  progreso: number | null;
  /** El cliente no aceptó compartir su historial. */
  rechazado: boolean;
};

const ESTADOS: Record<string, EstadoDeMensaje> = {
  PENDING: "pending",
  SENT: "sent",
  DELIVERED: "delivered",
  READ: "read",
  PLAYED: "read",
  ERROR: "failed",
};

function soloDigitos(s: string | undefined): string {
  return (s ?? "").replace(/\D/g, "");
}

function aFecha(timestamp: string | undefined): Date {
  const n = Number(timestamp);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000) : new Date();
}

function identidadDelHilo(hilo: WebhookHistoryThread): ResolvedIdentity | null {
  const waUserId =
    hilo.context?.user_id ??
    hilo.messages?.find((m) => m.from_user_id)?.from_user_id ??
    null;
  const telefono = hilo.context?.wa_id ?? hilo.id;
  if (telefono) {
    const phone = normalizeMx(soloDigitos(telefono));
    if (phone) return { identity: phone, phone, waUserId, profileName: null };
  }
  if (waUserId) {
    return { identity: `${BSUID_PREFIX}${waUserId}`, phone: null, waUserId, profileName: null };
  }
  return null;
}

function mensajeDeHistorial(
  m: WebhookHistoryMessage,
  telefonoDelNegocio: string
): MensajeDeHistorial | null {
  const cuerpo = m.type === "text" ? m.text?.body : undefined;
  if (!m.id || !cuerpo) return null;
  const saliente =
    !m.from_user_id && m.from != null && normalizeMx(soloDigitos(m.from)) === telefonoDelNegocio;
  const direction = saliente ? "out" : "in";
  const status =
    ESTADOS[String(m.history_context?.status ?? "").toUpperCase()] ??
    (direction === "out" ? "sent" : "delivered");
  return { waMessageId: m.id, direction, text: cuerpo, status, timestamp: aFecha(m.timestamp) };
}

/** Interpreta el `value` de un webhook `history`. Pura: no toca la base. */
export function planearHistorial(value: WebhookValue): PlanDeHistorial {
  const telefonoDelNegocio = normalizeMx(soloDigitos(value.metadata?.display_phone_number));
  const plan: PlanDeHistorial = { hilos: [], descartados: 0, progreso: null, rechazado: false };

  for (const lote of value.history ?? []) {
    if (lote.errors?.length) plan.rechazado = true;
    if (typeof lote.metadata?.progress === "number") plan.progreso = lote.metadata.progress;

    for (const hilo of lote.threads ?? []) {
      const total = hilo.messages?.length ?? 0;
      const identidad = identidadDelHilo(hilo);
      if (!identidad) {
        plan.descartados += total;
        continue;
      }
      const mensajes = (hilo.messages ?? []).flatMap((m) => {
        const plano = mensajeDeHistorial(m, telefonoDelNegocio);
        return plano ? [plano] : [];
      });
      plan.descartados += total - mensajes.length;
      if (mensajes.length > 0) plan.hilos.push({ identidad, mensajes });
    }
  }
  return plan;
}

export type ContactosDeAgenda = { altas: ResolvedIdentity[]; bajas: number };

/** Interpreta el `value` de `smb_app_state_sync`. Pura: no toca la base. */
export function contactosDeStateSync(value: WebhookValue): ContactosDeAgenda {
  const r: ContactosDeAgenda = { altas: [], bajas: 0 };
  for (const e of value.state_sync ?? []) {
    if (e.type !== "contact") continue;
    if (e.action === "remove") {
      r.bajas += 1;
      continue;
    }
    if (e.action !== "add") continue;
    const waUserId = e.contact?.user_id ?? null;
    const telefono = soloDigitos(e.contact?.phone_number);
    const nombre = (e.contact?.full_name ?? e.contact?.first_name ?? "").trim() || null;
    if (telefono) {
      const phone = normalizeMx(telefono);
      r.altas.push({ identity: phone, phone, waUserId, profileName: nombre });
    } else if (waUserId) {
      r.altas.push({ identity: `${BSUID_PREFIX}${waUserId}`, phone: null, waUserId, profileName: nombre });
    }
  }
  return r;
}

/**
 * Guarda el historial de un `value` `history`. Lanza si la base falla, para que
 * el barrido lo reintente (es idempotente). Devuelve cuántos mensajes entraron.
 */
export async function processHistoryValue(value: WebhookValue): Promise<number> {
  const phoneNumberId = value.metadata?.phone_number_id;
  if (!phoneNumberId) return 0;
  const credentials = await getCredentialsByPhoneNumberId(phoneNumberId);
  if (!credentials) {
    console.warn(`[historial] phone_number_id desconocido (${phoneNumberId}): descartado`);
    return 0;
  }

  const plan = planearHistorial(value);
  if (plan.rechazado) {
    console.warn("[historial] el cliente no aceptó compartir su historial de chats");
    return 0;
  }

  const organizationId = credentials.organizationId;
  let guardados = 0;
  for (const hilo of plan.hilos) {
    guardados += await guardarHilo(organizationId, phoneNumberId, hilo);
  }
  console.log(
    `[historial] ${guardados} mensajes nuevos en ${plan.hilos.length} hilos` +
      `${plan.descartados ? `, ${plan.descartados} descartados` : ""}` +
      `${plan.progreso != null ? `, avance ${plan.progreso}%` : ""}`
  );
  return guardados;
}

/**
 * `greatest(coalesce(columna, f), f)`: la columna solo avanza. La fecha viaja
 * como texto ISO con cast: en SQL crudo, `postgres-js` no sabe de qué tipo es
 * un `Date` suelto y la consulta falla.
 */
function adelantar(columna: AnyPgColumn, fecha: Date) {
  const iso = fecha.toISOString();
  return sql`greatest(coalesce(${columna}, ${iso}::timestamp), ${iso}::timestamp)`;
}

async function guardarHilo(
  organizationId: string,
  phoneNumberId: string,
  hilo: HiloDeHistorial
): Promise<number> {
  const db = getDb();
  const { contact } = await getOrCreateContactByIdentity(organizationId, hilo.identidad);
  const conversation = await getOrCreateConversation(organizationId, contact.id, {
    waPhoneNumberId: phoneNumberId,
  });

  let nuevos = 0;
  for (let i = 0; i < hilo.mensajes.length; i += LOTE_DE_MENSAJES) {
    const lote = hilo.mensajes.slice(i, i + LOTE_DE_MENSAJES);
    const insertados = await db
      .insert(schema.message)
      .values(
        lote.map((m) => ({
          id: newId("message"),
          organizationId,
          conversationId: conversation.id,
          waMessageId: m.waMessageId,
          direction: m.direction,
          type: "text",
          text: m.text,
          status: m.status,
          origin: "manual" as const,
          waTimestamp: m.timestamp,
        }))
      )
      .onConflictDoNothing({ target: [schema.message.waMessageId] })
      .returning({ id: schema.message.id });
    nuevos += insertados.length;
  }
  if (nuevos === 0) return 0;

  // Solo se adelanta, nunca se retrocede: un historial viejo no pisa un
  // mensaje reciente. La ventana de 24 h depende de `last_inbound_at`, y es
  // verdad que un entrante de hace 5 minutos la tiene abierta.
  const ultimo = hilo.mensajes.reduce((a, m) => (m.timestamp > a ? m.timestamp : a), new Date(0));
  const ultimoEntrante = hilo.mensajes
    .filter((m) => m.direction === "in")
    .reduce<Date | null>((a, m) => (a && a > m.timestamp ? a : m.timestamp), null);
  await db
    .update(schema.conversation)
    .set({
      lastMessageAt: adelantar(schema.conversation.lastMessageAt, ultimo),
      ...(ultimoEntrante
        ? {
            lastInboundAt: adelantar(schema.conversation.lastInboundAt, ultimoEntrante),
          }
        : {}),
      updatedAt: new Date(),
    })
    .where(eq(schema.conversation.id, conversation.id));

  publish(organizationId, {
    type: "conversation.updated",
    data: { conversation: { id: conversation.id } },
  });
  return nuevos;
}

/**
 * Mejora el nombre de los contactos que YA existen con el de la agenda del
 * teléfono. No crea contactos y no pisa un nombre que escribió una persona.
 * Las bajas de la agenda no borran nada del CRM.
 */
export async function processStateSyncValue(value: WebhookValue): Promise<number> {
  const phoneNumberId = value.metadata?.phone_number_id;
  if (!phoneNumberId) return 0;
  const credentials = await getCredentialsByPhoneNumberId(phoneNumberId);
  if (!credentials) return 0;

  const { altas, bajas } = contactosDeStateSync(value);
  const db = getDb();
  let actualizados = 0;
  for (const alta of altas) {
    if (!alta.profileName) continue;
    const existente = await findWhatsappContact(credentials.organizationId, alta);
    if (!existente || existente.nameSource !== "perfil" || existente.name === alta.profileName) continue;
    await db
      .update(schema.contact)
      .set({ name: alta.profileName, updatedAt: new Date() })
      .where(
        and(
          eq(schema.contact.id, existente.id),
          eq(schema.contact.organizationId, credentials.organizationId)
        )
      );
    actualizados += 1;
  }
  if (altas.length || bajas) {
    console.log(`[agenda] ${actualizados} nombres actualizados de ${altas.length} altas; ${bajas} bajas ignoradas`);
  }
  return actualizados;
}
