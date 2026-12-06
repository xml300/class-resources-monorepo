import { lazy, Suspense } from "react";
import { BrowserRouter, Navigate, Route, Routes, useSearchParams } from "react-router-dom";
import { AuthProvider } from "./context/AuthContext";
import { DaysProvider } from "./context/DaysContext";
import { WebRtcHostProvider } from "./context/WebRtcHostContext";
import { Navbar } from "./components/Navbar";
import { WebRtcHostPanel } from "./components/WebRtcHostPanel";
import { ProtectedRoute } from "./components/ProtectedRoute";
import { StudentLayout } from "./layouts/StudentLayout";
import { AdminLayout } from "./layouts/AdminLayout";
import { HomePage } from "./pages/HomePage";

const ExerciseDetailPage = lazy(() =>
  import("./pages/ExerciseDetailPage").then((m) => ({
    default: m.ExerciseDetailPage,
  }))
);
const CodeDetailPage = lazy(() =>
  import("./pages/CodeDetailPage").then((m) => ({
    default: m.CodeDetailPage,
  }))
);
const ProjectDetailPage = lazy(() =>
  import("./pages/ProjectDetailPage").then((m) => ({
    default: m.ProjectDetailPage,
  }))
);
const ResourceDetailPage = lazy(() =>
  import("./pages/ResourceDetailPage").then((m) => ({
    default: m.ResourceDetailPage,
  }))
);
const EditorPage = lazy(() =>
  import("./pages/EditorPage").then((m) => ({
    default: m.EditorPage,
  }))
);
const SlidesPage = lazy(() =>
  import("./pages/SlidesPage").then((m) => ({
    default: m.SlidesPage,
  }))
);
const RemoteControlPage = lazy(() =>
  import("./pages/RemoteControlPage").then((m) => ({
    default: m.RemoteControlPage,
  }))
);
const AdminLoginPage = lazy(() =>
  import("./pages/AdminLoginPage").then((m) => ({ default: m.AdminLoginPage }))
);
const AdminDashboardPage = lazy(() =>
  import("./pages/AdminDashboardPage").then((m) => ({
    default: m.AdminDashboardPage,
  }))
);
const AdminDayResourcesPage = lazy(() =>
  import("./pages/AdminDayResourcesPage").then((m) => ({
    default: m.AdminDayResourcesPage,
  }))
);
const AdminProjectsPage = lazy(() =>
  import("./pages/AdminProjectsPage").then((m) => ({
    default: m.AdminProjectsPage,
  }))
);
const AdminPullRequestsPage = lazy(() =>
  import("./pages/AdminPullRequestsPage").then((m) => ({
    default: m.AdminPullRequestsPage,
  }))
);

function LegacySectionRedirect({ hash }: { hash: string }) {
  const [searchParams] = useSearchParams();
  const day = searchParams.get("day");
  const query = day ? `?day=${encodeURIComponent(day)}` : "";
  return <Navigate to={`/${query}#${hash}`} replace />;
}

function RouteFallback() {
  return (
    <div className="flex min-h-[50vh] items-center justify-center">
      <div className="h-7 w-7 animate-spin rounded-full border-4 border-emerald-500 border-t-transparent" />
    </div>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <DaysProvider>
          <WebRtcHostProvider>
            <div className="min-h-screen w-full max-w-full overflow-x-clip bg-zinc-950 text-zinc-100">
              <Navbar />
              <WebRtcHostPanel />
              <main className="w-full max-w-full">
                <Suspense fallback={<RouteFallback />}>
                  <Routes>
                    <Route element={<StudentLayout />}>
                      <Route path="/" element={<HomePage />} />
                      <Route
                        path="/resources/:id"
                        element={<ResourceDetailPage />}
                      />
                      <Route
                        path="/exercises"
                        element={<LegacySectionRedirect hash="section-challenges" />}
                      />
                      <Route
                        path="/exercises/:id"
                        element={<ExerciseDetailPage />}
                      />
                      <Route
                        path="/code"
                        element={<LegacySectionRedirect hash="section-code" />}
                      />
                      <Route path="/code/:id" element={<CodeDetailPage />} />
                      <Route
                        path="/projects"
                        element={<LegacySectionRedirect hash="section-projects" />}
                      />
                      <Route
                        path="/projects/:id"
                        element={<ProjectDetailPage />}
                      />
                    </Route>

                    <Route path="/editor" element={<EditorPage />} />
                    <Route path="/editor/:projectId" element={<EditorPage />} />
                    <Route path="/slides" element={<SlidesPage />} />
                    <Route path="/remote" element={<RemoteControlPage />} />
                    <Route path="/remote/:code" element={<RemoteControlPage />} />

                    <Route path="/admin/login" element={<AdminLoginPage />} />

                    <Route
                      element={
                        <ProtectedRoute>
                          <AdminLayout />
                        </ProtectedRoute>
                      }
                    >
                      <Route path="/admin" element={<AdminDashboardPage />} />
                      <Route
                        path="/admin/days/:id"
                        element={<AdminDayResourcesPage />}
                      />
                      <Route
                        path="/admin/projects"
                        element={<AdminProjectsPage />}
                      />
                      <Route
                        path="/admin/prs"
                        element={<AdminPullRequestsPage />}
                      />
                    </Route>
                  </Routes>
                </Suspense>
              </main>
            </div>
          </WebRtcHostProvider>
        </DaysProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}

export default App;
