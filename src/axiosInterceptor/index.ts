import axios from "axios";
import getBackendURL from "../utils/getBackendURL";

let browserIDCheck = localStorage.getItem("browser-id");
if (!browserIDCheck) {
  browserIDCheck =
    typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  localStorage.setItem("browser-id", browserIDCheck);
}

const axiosRetry = axios.create({
  baseURL: getBackendURL(),
  withCredentials: true,
});

const axiosNoRetry = axios.create({
  baseURL: getBackendURL(),
  withCredentials: true,
});

axiosRetry.interceptors.request.use((config) => {
  config.headers.uuid = browserIDCheck || "unknown";
  return config;
});

axiosRetry.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error?.config;
    if (!error?.response || error.response.status !== 401 || !originalRequest) {
      return Promise.reject(error);
    }
    if (
      originalRequest._retried ||
      originalRequest.url === "/user-service/get-token" ||
      originalRequest.url === "/user-service/login" ||
      originalRequest.url === "/user-service/create" ||
      originalRequest.url === "/user-service/guest-session"
    ) {
      return Promise.reject(error);
    }

    originalRequest._retried = true;
    try {
      await axiosNoRetry.post("/user-service/get-token");
      return axiosRetry(originalRequest);
    } catch {
      return Promise.reject(error);
    }
  }
);

export default axiosRetry;
