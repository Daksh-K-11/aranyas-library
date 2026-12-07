/** @type {import('next').NextConfig} */
const nextConfig = {
  images: {
    unoptimized: true,
  },
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=()" },
        ],
      },
    ]
  },
  async redirects() {
    // Shared links from before "libraries" were renamed "shelves" keep working.
    return [
      { source: "/public/library/:slug", destination: "/shelf/:slug", permanent: true },
      { source: "/library/:slug", destination: "/shelf/:slug", permanent: true },
    ]
  },
}

export default nextConfig
