export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const json = (data, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { "Content-Type": "application/json; charset=utf-8", ...corsHeaders },
      });

    const isAuthorized = () => {
      const token = env.ADMIN_TOKEN;
      if (!token) return false;
      const auth = request.headers.get("Authorization") || "";
      return auth === `Bearer ${token}`;
    };

    const parseJsonArray = (val) => {
      if (Array.isArray(val)) return val;
      if (typeof val !== "string" || !val.trim()) return [];
      try {
        const parsed = JSON.parse(val);
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return val.split(",").map((s) => s.trim()).filter(Boolean);
      }
    };

    try {
      // GET /api/products — return sizes & colors as arrays
      if (url.pathname === "/api/products" && request.method === "GET") {
        const { results } = await env.DB.prepare(
          "SELECT id, name, category, price, mrp, stock, sizes, colors, image_url, description FROM products ORDER BY rowid DESC"
        ).all();

        const products = (results || []).map((row) => ({
          ...row,
          sizes: parseJsonArray(row.sizes),
          colors: parseJsonArray(row.colors),
        }));
        return json(products);
      }

      // POST /api/products — upsert product including colors
      if (url.pathname === "/api/products" && request.method === "POST") {
        if (!isAuthorized()) return json({ error: "Unauthorized" }, 401);
        const body = await request.json();
        const id = String(body.id || "").trim().toUpperCase();
        if (!id) return json({ error: "Product id is required" }, 400);

        const sizesJson = JSON.stringify(parseJsonArray(body.sizes));
        const colorsJson = JSON.stringify(parseJsonArray(body.colors));

        await env.DB.prepare(
          `INSERT INTO products (id, name, category, price, mrp, stock, sizes, colors, image_url, description)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             category = excluded.category,
             price = excluded.price,
             mrp = excluded.mrp,
             stock = excluded.stock,
             sizes = excluded.sizes,
             colors = excluded.colors,
             image_url = CASE WHEN excluded.image_url != '' THEN excluded.image_url ELSE products.image_url END,
             description = excluded.description`
        )
          .bind(
            id,
            String(body.name || ""),
            String(body.category || "Men's"),
            Number(body.price || 0),
            Number(body.mrp ?? body.price ?? 0),
            Number(body.stock ?? 0),
            sizesJson,
            colorsJson,
            String(body.image_url || ""),
            String(body.description || "")
          )
          .run();

        return json({ ok: true, id });
      }

      // GET /api/orders (Admin)
      if (url.pathname === "/api/orders" && request.method === "GET") {
        if (!isAuthorized()) return json({ error: "Unauthorized" }, 401);
        const { results } = await env.DB.prepare(
          "SELECT * FROM orders ORDER BY created_at DESC"
        ).all();
        return json(results || []);
      }

      // GET /api/customers (Admin)
      if (url.pathname === "/api/customers" && request.method === "GET") {
        if (!isAuthorized()) return json({ error: "Unauthorized" }, 401);
        const { results } = await env.DB.prepare(
          "SELECT * FROM customers ORDER BY created_at DESC"
        ).all();
        return json(results || []);
      }

      // Static assets fallback (Workers Assets binding)
      if (env.ASSETS) {
        return env.ASSETS.fetch(request);
      }
      return json({ error: "Not found" }, 404);
    } catch (err) {
      return json({ error: err.message || "Internal Server Error" }, 500);
    }
  },
};
