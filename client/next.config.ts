import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Le service worker doit être revérifié à chaque visite : une copie figée garderait d'anciens clients.
  async headers() {
    return [{ source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache" }] }];
  },
};

export default nextConfig;
