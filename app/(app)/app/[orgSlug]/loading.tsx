export default function WorkspaceLoading() {
  return (
    <div className="space-y-6 animate-pulse">
      <div className="flex items-center justify-between gap-4">
        <div className="space-y-2">
          <div className="h-7 w-52 rounded-md bg-muted" />
          <div className="h-4 w-72 rounded-md bg-muted/70" />
        </div>
        <div className="h-9 w-36 rounded-md bg-muted" />
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {["k1", "k2", "k3", "k4"].map((k) => (
          <div key={k} className="h-24 rounded-xl border border-border/60 bg-card/60" />
        ))}
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="h-64 rounded-xl border border-border/60 bg-card/60" />
        <div className="h-64 rounded-xl border border-border/60 bg-card/60" />
      </div>
    </div>
  );
}
