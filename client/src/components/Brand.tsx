export function Logo({ size = 34 }: { size?: number }) {
  return (
    <span className="brand">
      <img src="/logo.svg" width={size} height={size} alt="" />
      <span className="brand-name">
        IDEA <span className="grad-text">AI</span>
      </span>
    </span>
  );
}
