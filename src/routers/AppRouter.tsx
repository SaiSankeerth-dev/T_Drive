import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { PublicDownloadPage } from "../components/TDrive/PublicDownloadPage";
import { TDriveAuthPage } from "../components/TDrive/TDriveAuthPage";
import { TDriveShell } from "../components/TDrive/TDriveShell";

const AppRouter = () => {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<TDriveAuthPage />} />
        <Route
          path="/public-download/:id/:tempToken"
          element={<PublicDownloadPage />}
        />
        <Route path="/public-download/:id" element={<PublicDownloadPage />} />
        <Route path="/public-download" element={<PublicDownloadPage />} />
        <Route path="/home" element={<TDriveShell />} />
        <Route path="/my-drive" element={<TDriveShell />} />
        <Route path="/shared-drives" element={<TDriveShell />} />
        <Route path="/projects" element={<TDriveShell />} />
        <Route path="/computers" element={<TDriveShell />} />
        <Route path="/folder/:id" element={<TDriveShell />} />
        <Route path="/recent" element={<TDriveShell />} />
        <Route path="/starred" element={<TDriveShell />} />
        <Route path="/shared-with-me" element={<TDriveShell />} />
        <Route path="/spam" element={<TDriveShell />} />
        <Route path="/trash" element={<TDriveShell />} />
        <Route path="/storage" element={<TDriveShell />} />
        <Route path="/search/:query" element={<TDriveShell />} />
        <Route path="/search" element={<TDriveShell />} />
        <Route path="/settings" element={<TDriveShell />} />
        <Route path="*" element={<Navigate to="/home" replace />} />
      </Routes>
    </BrowserRouter>
  );
};

export default AppRouter;
