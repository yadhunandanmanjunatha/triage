// Steady background traffic so the agent has something to watch.
import http from "k6/http";

const BASE = __ENV.BASE_URL || "http://frontend-api:8000";

export const options = {
  discardResponseBodies: true,
  // Re-resolve names quickly so a recreated container (new IP) gets traffic again.
  dns: { ttl: "1s", select: "first", policy: "preferIPv4" },
  scenarios: {
    browse: {
      executor: "constant-arrival-rate",
      exec: "browse",
      rate: 5,
      timeUnit: "1s",
      duration: "720h",
      preAllocatedVUs: 10,
      maxVUs: 60,
    },
    checkout: {
      executor: "constant-arrival-rate",
      exec: "checkout",
      rate: 5,
      timeUnit: "1s",
      duration: "720h",
      preAllocatedVUs: 10,
      maxVUs: 60,
    },
  },
};

export function browse() {
  http.get(`${BASE}/api/products`, { timeout: "10s" });
}

export function checkout() {
  const body = JSON.stringify({ product_id: 1 + Math.floor(Math.random() * 5), quantity: 1 + Math.floor(Math.random() * 3) });
  http.post(`${BASE}/api/checkout`, body, { headers: { "Content-Type": "application/json" }, timeout: "10s" });
}
