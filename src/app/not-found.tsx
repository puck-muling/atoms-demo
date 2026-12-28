import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="lost">
      <h1>这个网址没有内容</h1>
      <Link className="button" href="/">回首页</Link>
    </main>
  );
}
