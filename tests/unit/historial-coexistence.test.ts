import { describe, expect, it } from "vitest";
import {
  contactosDeStateSync,
  planearHistorial,
} from "@/server/inbox/historial";
import type { WebhookValue } from "@/server/inbox/webhook";

const NEGOCIO = "15550783881";

function valorHistorial(threads: unknown[], metadata: Record<string, unknown> = {}): WebhookValue {
  return {
    messaging_product: "whatsapp",
    metadata: { display_phone_number: "+1 555 078 3881", phone_number_id: "106540352242922" },
    history: [{ metadata: { phase: 0, chunk_order: 1, progress: 10, ...metadata }, threads }],
  } as unknown as WebhookValue;
}

describe("planearHistorial", () => {
  it("clasifica por remitente: el número del negocio es saliente, el del cliente entrante", () => {
    const plan = planearHistorial(
      valorHistorial([
        {
          id: "16505551234",
          context: { wa_id: "16505551234", user_id: "US.1" },
          messages: [
            {
              from: NEGOCIO,
              id: "wamid.out",
              timestamp: "1738796547",
              type: "text",
              text: { body: "Hola" },
              history_context: { status: "READ" },
            },
            {
              from: "16505551234",
              from_user_id: "US.1",
              id: "wamid.in",
              timestamp: "1738796600",
              type: "text",
              text: { body: "Gracias" },
              history_context: { status: "DELIVERED" },
            },
          ],
        },
      ])
    );

    expect(plan.hilos).toHaveLength(1);
    const [hilo] = plan.hilos;
    expect(hilo?.identidad).toEqual({
      identity: "16505551234",
      phone: "16505551234",
      waUserId: "US.1",
      profileName: null,
    });
    expect(hilo?.mensajes).toEqual([
      expect.objectContaining({ waMessageId: "wamid.out", direction: "out", status: "read", text: "Hola" }),
      expect.objectContaining({ waMessageId: "wamid.in", direction: "in", status: "delivered", text: "Gracias" }),
    ]);
  });

  it("sin teléfono del cliente usa el BSUID como identidad", () => {
    const plan = planearHistorial(
      valorHistorial([
        {
          context: { user_id: "US.99" },
          messages: [
            { from_user_id: "US.99", id: "wamid.a", timestamp: "1738796547", type: "text", text: { body: "hola" } },
          ],
        },
      ])
    );
    expect(plan.hilos[0]?.identidad.identity).toBe("bsuid:US.99");
    expect(plan.hilos[0]?.identidad.phone).toBeNull();
    expect(plan.hilos[0]?.mensajes[0]?.direction).toBe("in");
  });

  it("descarta lo que no es texto (marcadores de media, tipos sin contenido) y lo cuenta", () => {
    const plan = planearHistorial(
      valorHistorial([
        {
          id: "16505551234",
          context: { wa_id: "16505551234" },
          messages: [
            { from: NEGOCIO, id: "wamid.m", timestamp: "1738796547", type: "media_placeholder" },
            { from: NEGOCIO, id: "wamid.i", timestamp: "1738796548", type: "image", image: { id: "9" } },
            { from: NEGOCIO, id: "wamid.t", timestamp: "1738796549", type: "text", text: { body: "ok" } },
          ],
        },
      ])
    );
    expect(plan.hilos[0]?.mensajes.map((m) => m.waMessageId)).toEqual(["wamid.t"]);
    expect(plan.descartados).toBe(2);
  });

  it("descarta un hilo sin identidad utilizable sin tumbar el resto", () => {
    const plan = planearHistorial(
      valorHistorial([
        { messages: [{ from_user_id: undefined, id: "x", timestamp: "1", type: "text", text: { body: "a" } }] },
        {
          id: "16505551234",
          context: { wa_id: "16505551234" },
          messages: [{ from: "16505551234", id: "y", timestamp: "1738796547", type: "text", text: { body: "b" } }],
        },
      ])
    );
    expect(plan.hilos).toHaveLength(1);
    expect(plan.descartados).toBe(1);
  });

  it("devuelve el progreso y trata la negativa del cliente como un plan vacío", () => {
    const aceptado = planearHistorial(valorHistorial([], { phase: 2, progress: 100 }));
    expect(aceptado.progreso).toBe(100);

    const rechazado = planearHistorial({
      messaging_product: "whatsapp",
      metadata: { phone_number_id: "1" },
      history: [{ errors: [{ code: 2593109, title: "declined" }] }],
    } as unknown as WebhookValue);
    expect(rechazado.hilos).toEqual([]);
    expect(rechazado.rechazado).toBe(true);
  });

  it("tolera un valor sin historial", () => {
    expect(planearHistorial({} as WebhookValue).hilos).toEqual([]);
  });

  it("estado desconocido o ausente cae en delivered/sent según el sentido", () => {
    const plan = planearHistorial(
      valorHistorial([
        {
          id: "16505551234",
          context: { wa_id: "16505551234" },
          messages: [
            { from: NEGOCIO, id: "o", timestamp: "1738796547", type: "text", text: { body: "a" } },
            { from: "16505551234", id: "i", timestamp: "1738796548", type: "text", text: { body: "b" } },
            { from: NEGOCIO, id: "e", timestamp: "1738796549", type: "text", text: { body: "c" }, history_context: { status: "ERROR" } },
          ],
        },
      ])
    );
    expect(plan.hilos[0]?.mensajes.map((m) => m.status)).toEqual(["sent", "delivered", "failed"]);
  });
});

describe("contactosDeStateSync", () => {
  const valor = (state_sync: unknown[]) =>
    ({ metadata: { phone_number_id: "1" }, state_sync }) as unknown as WebhookValue;

  it("convierte altas en contactos con su nombre de la agenda", () => {
    const r = contactosDeStateSync(
      valor([
        {
          type: "contact",
          action: "add",
          contact: { full_name: "Pablo Morales", first_name: "Pablo", phone_number: "16505551234", user_id: "US.1" },
        },
      ])
    );
    expect(r.altas).toEqual([
      { identity: "16505551234", phone: "16505551234", waUserId: "US.1", profileName: "Pablo Morales" },
    ]);
    expect(r.bajas).toBe(0);
  });

  it("usa el BSUID cuando no hay teléfono", () => {
    const r = contactosDeStateSync(
      valor([{ type: "contact", action: "add", contact: { full_name: "Ana", user_id: "US.7" } }])
    );
    expect(r.altas[0]?.identity).toBe("bsuid:US.7");
  });

  it("cuenta las bajas pero no las convierte en altas (no se borra nada)", () => {
    const r = contactosDeStateSync(
      valor([{ type: "contact", action: "remove", contact: { phone_number: "16505551234", user_id: "US.1" } }])
    );
    expect(r.altas).toEqual([]);
    expect(r.bajas).toBe(1);
  });

  it("ignora entradas que no son contactos o no traen identidad", () => {
    const r = contactosDeStateSync(
      valor([
        { type: "otra_cosa", action: "add", contact: { phone_number: "1" } },
        { type: "contact", action: "add", contact: { full_name: "Sin id" } },
      ])
    );
    expect(r.altas).toEqual([]);
  });
});
