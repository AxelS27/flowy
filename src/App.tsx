import { lazy, Suspense } from "react";

const IslandOverlayView = lazy(() =>
  import("./views/IslandOverlayView").then((m) => ({ default: m.IslandOverlayView })),
);
const MainAppView = lazy(() =>
  import("./views/MainAppView").then((m) => ({ default: m.MainAppView })),
);
const CelebrationOverlayView = lazy(() =>
  import("./views/CelebrationOverlayView").then((m) => ({ default: m.CelebrationOverlayView })),
);

export function App() {
  if (window.location.hash === "#/celebration" || window.location.hash === "#celebration") {
    return (
      <Suspense fallback={null}>
        <CelebrationOverlayView />
      </Suspense>
    );
  }

  if (window.location.hash.includes("island")) {
    return (
      <Suspense fallback={null}>
        <IslandOverlayView />
      </Suspense>
    );
  }

  return (
    <Suspense fallback={null}>
      <MainAppView />
    </Suspense>
  );
}

export default App;
