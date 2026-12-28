/** 卷尺：拉出多长，就是真的有多少。首页量字数，工作台量代码行数。 */
export function Tape({ value, major, pxPerUnit, label }: {
  value: number;
  /** 每隔多少标一个数字。 */
  major: number;
  pxPerUnit: number;
  label: string;
}) {
  const marks = Array.from({ length: Math.floor(value / major) }, (_, i) => (i + 1) * major);
  return (
    <div className="tape" role="img" aria-label={label}>
      <div
        className="tape-blade"
        style={{ width: value * pxPerUnit, '--tick': `${(major / 10) * pxPerUnit}px` } as React.CSSProperties}
      >
        {marks.map((m) => (
          <span key={m} style={{ left: m * pxPerUnit }}>{m}</span>
        ))}
      </div>
    </div>
  );
}
