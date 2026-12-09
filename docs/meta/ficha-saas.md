# Ficha del SaaS — Vocero CRM (SparkMind)

Fuente de todos los campos del panel de Meta, los textos del App Review y la
gestión de datos. **Sin secretos**: solo nombres de variables.

Última revisión: 2026-12-09. Los `PENDIENTE` los confirma el dueño en su panel o
con sus documentos; no se inventan.

## Producto

| Dato | Valor | Estado |
|---|---|---|
| Producto | Vocero CRM, CRM de WhatsApp self-hosted (MIT) con agente conectable y Laboratorio de auto-evaluación | Repo |
| Nombre visible de la app en Meta | Spark Mind | Captura del panel |
| App ID | 1115514074405080 (público por diseño) | Captura del panel |
| Modelo de negocio | Multi-tenant: una instancia sirve a varios negocios (`/admin`, `/t/{slug}`, specs 067 y 068); una sola app de Meta para todos | CLAUDE.md |
| Cada cliente conecta | Su propia WABA, en su propio portafolio, con Embedded Signup (+ Coexistence con la app WhatsApp Business) | Código |
| Permisos a pedir | Solo `whatsapp_business_messaging` y `whatsapp_business_management`. `public_profile` en un segundo envío el mismo día de la aprobación | Skill |

## Dominios y URLs

| Dato | Valor | Estado |
|---|---|---|
| Instancia | `https://crm.sparkmindgt.com` (commit en vivo `d38ec11`, v2.7.0) | Verificado en vivo |
| Dominios de la app (Meta) | `sparkmindgt.com`, `crm.sparkmindgt.com` | Captura del panel |
| Política de privacidad | **Valor correcto:** `https://crm.sparkmindgt.com/privacidad` (200) | Hoy el panel tiene `https://sparkmindgt.com/en/privacy/` → **CAMBIAR** |
| Condiciones del servicio | **Valor correcto:** `https://crm.sparkmindgt.com/terminos` (200) | Hoy el panel tiene `https://sparkmindgt.com/en/terms/` → **CAMBIAR** |
| Eliminación de datos (callback) | **Valor correcto:** `https://crm.sparkmindgt.com/api/meta/eliminar-datos` (POST firmado; 400 sin firma válida) | Hoy el panel apunta a un webhook de n8n → **CAMBIAR** |
| Página de estado de eliminación | `https://crm.sparkmindgt.com/eliminar-datos` (200) | Verificado en vivo |
| Desautorización (Facebook Login for Business) | `https://crm.sparkmindgt.com/api/meta/desautorizar` | PENDIENTE: confirmar en el panel |
| Dominios permitidos para el SDK de JavaScript | `https://crm.sparkmindgt.com` (sin comodines) | PENDIENTE: confirmar en el panel |
| Webhook de WhatsApp | `https://crm.sparkmindgt.com/api/webhooks/wa/<META_WEBHOOK_VERIFY_TOKEN>` por negocio; handshake con token malo no devuelve el `challenge` | Verificado en vivo (caso negativo) |
| Espacio de revisión para el revisor | PENDIENTE: ver abajo |  |

## Contacto, identidad legal e ícono

| Dato | Valor | Estado |
|---|---|---|
| Correo de contacto (panel) | `product@sparkmindgt.com` (dominio propio) | Captura del panel |
| `LEGAL_NAME` (Coolify) | La que firma las páginas públicas; la de eliminar-datos ya dice «SparkMind» | Verificado en vivo |
| `LEGAL_CONTACT_EMAIL` (Coolify) | Debe ser el mismo `product@sparkmindgt.com` | PENDIENTE: confirmar |
| **Razón social exacta del portafolio verificado** | `{{RAZON_SOCIAL_EXACTA}}` | **PENDIENTE (bloqueante)**: copiarla literal de Business Suite → Información del negocio. El responsable de datos del formulario y de la política debe coincidir al 100 % |
| País del responsable | PENDIENTE (el del portafolio) |  |
| Portafolio verificado | PENDIENTE: Seguridad → Verificación del negocio debe decir «Verificado» | Sin esto no hay envío |
| ¿Opera en la UE? | PENDIENTE (si sí, hay que llenar el delegado de protección de datos) |  |
| Ícono | Subido en el panel (logo SparkMind Labs) | PENDIENTE: debe ser PNG de exactamente 1024×1024 |
| Categoría | Hoy «Bots de Messenger para empresas» | Cambiar por una de mensajería o negocio acorde a un CRM de WhatsApp |

## Proveedores con acceso a datos (para «Gestión de datos»)

Declara solo los que usas de verdad, con nombre legal, categoría y país. Debe
coincidir con lo que dice `/privacidad` (menciona a Meta Platforms y al
proveedor de IA).

| Proveedor | Para qué | Estado |
|---|---|---|
| Meta Platforms, Inc. | WhatsApp Cloud API | Código |
| Hosting del VPS (Coolify, `163.192.135.29`) | Aplicación y archivos (`MEDIA_DIR`, disco) | PENDIENTE: nombre legal y país del proveedor del VPS |
| Base de datos | PostgreSQL en el mismo servidor (self-hosted) | Código; sin tercero |
| Proveedor de IA | OpenRouter-compatible, opcional; el negocio pone su propia llave en Ajustes → IA | PENDIENTE: declarar como condicionado y nombrar el proveedor real |
| Cerebro conectado (Nea u otro) | Contesta por `/api/bot/*`; no recibe el token de WhatsApp | PENDIENTE: declarar si está activo en producción (hoy: bandeja manual) |
| n8n (`n8n.sparkmindgt.com`) | Solo si procesa datos de esta app | PENDIENTE: confirmar si debe declararse |

## Flujo técnico (para los textos del App Review)

1. El administrador del negocio abre Ajustes → WhatsApp y pulsa «Conectar con Meta».
2. Se abre Embedded Signup (`FB.login` con `config_id`, `response_type: code`, `featureType: whatsapp_business_app_onboarding`).
3. El backend canjea el `code`, verifica que el número pertenezca a la WABA, registra el número con PIN solo si no está `CONNECTED` (nunca en Coexistence), guarda el token cifrado (AES-256-GCM) y suscribe la WABA (`subscribed_fields=messages`), la cuenta de mensajes y el número al webhook del negocio.
4. Los mensajes entran a la bandeja, se contestan dentro de la ventana de 24 h o con plantillas, y los estados se actualizan por webhook.
5. Desautorizar o eliminar datos desde Meta llama a los callbacks y marca la conexión como «reconectar» o borra token e IDs.

## Variables de entorno (solo nombres)

`META_APP_ID`, `META_APP_SECRET`, `META_EMBEDDED_CONFIG_ID`,
`META_WEBHOOK_VERIFY_TOKEN`, `META_GRAPH_API_VERSION` (v26.0), `ENCRYPTION_KEY`,
`LEGAL_NAME`, `LEGAL_CONTACT_EMAIL`, `APP_BASE_URL`.

## Espacio de revisión

PENDIENTE: definir la URL y el usuario de prueba que verá el revisor (debe
abrir en incógnito), con el número de prueba de Meta conectado por token de
usuario del sistema. En el espacio de revisión, «Conectar con Meta» debe abrir
el popup aunque ya exista una conexión (hoy el botón no se deshabilita por eso).

IDs de la WABA de prueba y del número de prueba: PENDIENTE (anotar en la bitácora).

## Señales de alarma abiertas

- Callback de eliminación de datos apunta a n8n, no al CRM.
- Privacidad y términos apuntan al sitio de marketing, no a las páginas del CRM.
- Categoría de la app orientada a Messenger.
- Razón social del portafolio sin confirmar.
- Proveedores (VPS, IA) sin nombre legal ni país.
