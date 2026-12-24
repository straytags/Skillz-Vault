import type { NextConfig } from "next";

const isTauriBuild = process.env.TAURI_BUILD === "true";
const nextConfig: NextConfig = {
  output: isTauriBuild ? "export" : undefined,
  trailingSlash: isTauriBuild ? true : undefined,
  images: {
    unoptimized: true,
  },

};

export default nextConfig;
