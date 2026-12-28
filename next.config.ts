import type { NextConfig } from 'next';

const config: NextConfig = {
  poweredByHeader: false,
  // 打包进镜像时只带运行需要的文件。
  output: process.env.NEXT_OUTPUT === 'standalone' ? 'standalone' : undefined,
  devIndicators: false,
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          // 预览框只能运行我们塞进去的内容，不能自己跳到别的网址。
          { key: 'Content-Security-Policy', value: "frame-src 'none'; frame-ancestors 'none'; object-src 'none'; base-uri 'self'" },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'same-origin' },
        ],
      },
    ];
  },
};

export default config;
