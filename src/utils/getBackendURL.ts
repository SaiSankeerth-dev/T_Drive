const getBackendURL = () => {
  // @ts-ignore
  const envURL = import.meta.env.VITE_BACKEND_URL;
  if (envURL) {
    return envURL;
  }
  // @ts-ignore
  if (import.meta.env.DEV) {
    return "/api";
  }
  return window.location.origin;
};

export default getBackendURL;
