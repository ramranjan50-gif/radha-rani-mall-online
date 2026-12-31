const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function isAdmin(request, env) {
  const auth = request.headers.get("Authorization") || "";
  return Boolean(env.ADMIN_TOKEN) && auth === `Bearer ${env.ADMIN_TOKEN}`;
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { headers: CORS });

    const url = new URL(request.url);
    const path = url.pathname;

    // 1. Products read (public)
    if (path === "/api/products" && request.method === "GET") {
      const { results } = await env.DB.prepare("SELECT * FROM products ORDER BY id ASC").all();
      return json(results);
    }

    // 2. Categories read (public)
    if (path === "/api/categories" && request.method === "GET") {
      const { results } = await env.DB.prepare("SELECT * FROM categories ORDER BY sort_order ASC").all();
      return json(results);
    }

    // 3. Store config read (public)
    if (path === "/api/config" && request.method === "GET") {
      const { results } = await env.DB.prepare("SELECT key, value FROM store_config").all();
      const cfg = {};
      for (const row of results) cfg[row.key] = row.value;
      return json(cfg);
    }

    // 4. Product add/update (admin only)
    if (path === "/api/products" && request.method === "POST") {
      if (!isAdmin(request, env)) return json({ error: "Unauthorized" }, 401);
      const p = await request.json();
      await env.DB.prepare(`
        INSERT INTO products (id, name, category, price, mrp, stock, sizes, image_url, description, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(id) DO UPDATE SET
          name=excluded.name, category=excluded.category, price=excluded.price,
          mrp=excluded.mrp, stock=excluded.stock, sizes=excluded.sizes,
          image_url=excluded.image_url, description=excluded.description, updated_at=datetime('now')
      `).bind(
        p.id,
        p.name,
        p.category || "",
        Number(p.price || 0),
        Number(p.mrp || 0),
        Number(p.stock || 0),
        JSON.stringify(p.sizes || []),
        p.image_url || "",
        p.description || ""
      ).run();
      return json({ ok: true });
    }

    // 5. Customer register
    if (path === "/api/auth/register" && request.method === "POST") {
      const { name, phone, email, password, address } = await request.json();
      if (!name || !phone || !password) return json({ error: "Missing fields" }, 400);
      const id = `CUST-${Date.now()}`;
      const hash = await sha256(`${phone}:${password}`);
      await env.DB.prepare(`
        INSERT INTO customers (id, name, phone, email, password_hash, address)
        VALUES (?, ?, ?, ?, ?, ?)
      `).bind(id, name.trim(), phone.trim(), (email || "").trim(), hash, (address || "").trim()).run();
      return json({ ok: true, customer: { id, name, phone, address } });
    }

    // 6. Customer login
    if (path === "/api/auth/login" && request.method === "POST") {
      const { phone, password } = await request.json();
      const hash = await sha256(`${phone}:${password}`);
      const row = await env.DB.prepare(
        "SELECT id, name, phone, email, address FROM customers WHERE phone = ? AND password_hash = ?"
      ).bind((phone || "").trim(), hash).first();
      if (!row) return json({ error: "Invalid credentials" }, 401);
      return json({ ok: true, customer: row });
    }

    // 7. Order create
    if (path === "/api/orders" && request.method === "POST") {
      const o = await request.json();
      const id = o.id || `ORD-${Date.now()}`;
      await env.DB.prepare(`
        INSERT INTO orders (id, customer_id, customer_name, customer_phone, delivery_address, items_json, subtotal, status, payment_method)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        id,
        o.customer_id || null,
        o.customer_name || "",
        o.customer_phone || "",
        o.delivery_address || "",
        JSON.stringify(o.items || []),
        Number(o.subtotal || 0),
        o.status || "PENDING_WHATSAPP",
        o.payment_method || "WHATSAPP_COD"
      ).run();
      return json({ ok: true, order_id: id });
    }

    // 8. Orders read (admin = all, customer = own phone)
    if (path === "/api/orders" && request.method === "GET") {
      const phone = url.searchParams.get("phone");
      if (isAdmin(request, env)) {
        const { results } = await env.DB.prepare("SELECT * FROM orders ORDER BY created_at DESC").all();
        return json(results);
      }
      if (!phone) return json({ error: "Unauthorized" }, 401);
      const { results } = await env.DB.prepare(
        "SELECT id, customer_name, delivery_address, items_json, subtotal, status, payment_method, created_at FROM orders WHERE customer_phone = ? ORDER BY created_at DESC"
      ).bind(phone.trim()).all();
      return json(results);
    }

    // Static store files serve karna
    return env.ASSETS ? env.ASSETS.fetch(request) : new Response("Not found", { status: 404 });
  },
};
