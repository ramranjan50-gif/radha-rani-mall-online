const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS,
    },
  });
}

function isAdminAuthorized(request, env) {
  const auth = request.headers.get("Authorization") || "";
  return Boolean(env.ADMIN_TOKEN) && auth === `Bearer ${env.ADMIN_TOKEN}`;
}

async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    try {
      // 1. Products (Public GET, Admin POST)
      if (path === "/api/products" && request.method === "GET") {
        const { results } = await env.DB.prepare(
          "SELECT id, name, category, price, mrp, stock, sizes, image_url, description, updated_at FROM products ORDER BY updated_at DESC"
        ).all();
        return jsonResponse(results || []);
      }

      if (path === "/api/products" && request.method === "POST") {
        if (!isAdminAuthorized(request, env)) {
          return jsonResponse({ error: "Unauthorized" }, 401);
        }
        const body = await request.json();
        const id = String(body.id || "").trim().toUpperCase();
        if (!id || !body.name) {
          return jsonResponse({ error: "Product id and name are required" }, 400);
        }

        const sizesJson = JSON.stringify(Array.isArray(body.sizes) ? body.sizes : []);
        const now = new Date().toISOString().replace("T", " ").slice(0, 19);

        await env.DB.prepare(
          `INSERT INTO products (id, name, category, price, mrp, stock, sizes, image_url, description, updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             category = excluded.category,
             price = excluded.price,
             mrp = excluded.mrp,
             stock = excluded.stock,
             sizes = excluded.sizes,
             image_url = excluded.image_url,
             description = excluded.description,
             updated_at = excluded.updated_at`
        )
          .bind(
            id,
            String(body.name || "").trim(),
            String(body.category || "Men's").trim(),
            Number(body.price || 0),
            Number(body.mrp || body.price || 0),
            Number(body.stock ?? 0),
            sizesJson,
            String(body.image_url || "").trim(),
            String(body.description || "").trim(),
            now
          )
          .run();

        return jsonResponse({ ok: true, id });
      }

      // 2. Customer Auth (Register & Login)
      if (path === "/api/auth/register" && request.method === "POST") {
        const body = await request.json();
        const name = String(body.name || "").trim();
        const phone = String(body.phone || "").trim();
        const password = String(body.password || "");
        const rawAddress = String(body.address || "").trim();
        const extractedPin = String(body.pincode || "").trim() || (rawAddress.match(/\b(\d{6})\b/)?.[1] || "");
        const address = extractedPin
          ? rawAddress.replace(/\s*-?\s*\b\d{6}\b\s*$/, "").trim()
          : rawAddress;

        if (!name || !/^[0-9]{10}$/.test(phone) || password.length < 4) {
          return jsonResponse({ error: "Valid name, 10-digit phone, and password (min 4 chars) required" }, 400);
        }

        const existing = await env.DB.prepare(
          "SELECT id, name, phone, address, pincode, created_at FROM customers WHERE phone = ?1"
        )
          .bind(phone)
          .first();

        if (existing) {
          return jsonResponse({ error: "Phone already registered" }, 409);
        }

        const id = "CUST-" + crypto.randomUUID().slice(0, 8);
        const passwordHash = await sha256Hex(`${phone}:${password}`);
        const now = new Date().toISOString().replace("T", " ").slice(0, 19);

        await env.DB.prepare(
          `INSERT INTO customers (id, name, phone, password_hash, address, pincode, created_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`
        )
          .bind(id, name, phone, passwordHash, address, extractedPin, now)
          .run();

        return jsonResponse({
          ok: true,
          customer: { id, name, phone, address, pincode: extractedPin, created_at: now },
        });
      }

      if (path === "/api/auth/login" && request.method === "POST") {
        const body = await request.json();
        const phone = String(body.phone || "").trim();
        const password = String(body.password || "");

        if (!/^[0-9]{10}$/.test(phone) || !password) {
          return jsonResponse({ error: "Phone and password required" }, 400);
        }

        const passwordHash = await sha256Hex(`${phone}:${password}`);
        const customer = await env.DB.prepare(
          "SELECT id, name, phone, address, pincode, created_at FROM customers WHERE phone = ?1 AND password_hash = ?2"
        )
          .bind(phone, passwordHash)
          .first();

        if (!customer) {
          return jsonResponse({ error: "Invalid credentials" }, 401);
        }

        return jsonResponse({ ok: true, customer });
      }

      // 3. Customers List (Admin GET)
      if (path === "/api/customers" && request.method === "GET") {
        if (!isAdminAuthorized(request, env)) {
          return jsonResponse({ error: "Unauthorized" }, 401);
        }
        const { results } = await env.DB.prepare(
          "SELECT id, name, phone, address, pincode, created_at FROM customers ORDER BY created_at DESC"
        ).all();
        return jsonResponse(results || []);
      }

      // 4. Orders (Public POST, Admin GET)
      if (path === "/api/orders" && request.method === "POST") {
        const body = await request.json();
        const id = "ORD-" + Date.now().toString().slice(-6) + "-" + Math.floor(Math.random() * 90 + 10);
        const now = new Date().toISOString().replace("T", " ").slice(0, 19);
        const itemsJson = typeof body.items === "string" ? body.items : JSON.stringify(body.items || []);

        await env.DB.prepare(
          `INSERT INTO orders (id, customer_id, customer_name, customer_phone, delivery_address, items_json, subtotal, status, created_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`
        )
          .bind(
            id,
            body.customer_id || null,
            String(body.customer_name || "").trim(),
            String(body.customer_phone || "").trim(),
            String(body.delivery_address || "").trim(),
            itemsJson,
            Number(body.subtotal || 0),
            String(body.status || "PENDING_WHATSAPP").trim(),
            now
          )
          .run();

        return jsonResponse({ ok: true, id });
      }

      if (path === "/api/orders" && request.method === "GET") {
        if (!isAdminAuthorized(request, env)) {
          return jsonResponse({ error: "Unauthorized" }, 401);
        }
        const { results } = await env.DB.prepare(
          "SELECT id, customer_id, customer_name, customer_phone, delivery_address, items_json, subtotal, status, created_at FROM orders ORDER BY created_at DESC"
        ).all();
        return jsonResponse(results || []);
      }

      // Static assets / fallback
      if (env.ASSETS) {
        return env.ASSETS.fetch(request);
      }

      return jsonResponse({ error: "Not found" }, 404);
    } catch (err) {
      return jsonResponse({ error: err.message || "Internal error" }, 500);
    }
  },
};
