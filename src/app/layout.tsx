import type { Metadata, Viewport } from 'next';
import './globals.css';
import './landing.css';
import './versions.css';

export const metadata: Metadata = {
  title: '顺手',
  description: '说一句话，做一个马上能用的小工具。',
};
export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#455981' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
