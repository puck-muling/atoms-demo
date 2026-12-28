import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Home } from '@/components/Home';

// 构建时把三个已验收的示例交给首页。试用不需要创建项目或请求模型。
export const metadata = { title: '顺手：说句话，小工具就到手' };

export default function Page() {
  const demos = ['ledger', 'timer', 'days'].map((name) =>
    readFileSync(join(process.cwd(), 'src/components/light/tools', name + '.html'), 'utf8')
  );
  return <Home demos={demos} />;
}
