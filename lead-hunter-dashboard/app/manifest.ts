import type { MetadataRoute } from "next";

// "Add to Home Screen" on a phone: Lead Hunter then opens like an app, without the browser bars.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "INTRIGUE Lead Hunter",
    short_name: "Lead Hunter",
    description: "Find businesses, write to them and follow up.",
    id: "/overview",
    start_url: "/overview",
    display: "standalone",
    background_color: "#f3f1ec",
    theme_color: "#0b1526",
    icons: [
      { src: "/app-icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/app-icon-512.png", sizes: "512x512", type: "image/png" },
    ],
  };
}
