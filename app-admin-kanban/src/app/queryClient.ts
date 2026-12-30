import { QueryClient } from "@tanstack/react-query";
import { onAdminBoundary } from "../lib/adminBoundary";
import { AdminApiError } from "../lib/adminApi";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      gcTime: 10 * 60 * 1000,
      networkMode: "offlineFirst",
      refetchIntervalInBackground: false,
      refetchOnReconnect: true,
      refetchOnWindowFocus: true,
      retry: (failureCount, error) => {
        if (error instanceof DOMException && error.name === "AbortError") return false;
        if (
          error instanceof AdminApiError &&
          [400, 401, 403, 404, 409, 422, 429].includes(error.status)
        ) {
          return false;
        }
        return failureCount < 2;
      },
      retryDelay: (attempt, error) => {
        if (error instanceof AdminApiError && error.retryAfterSeconds) {
          return error.retryAfterSeconds * 1000;
        }
        return Math.min(1000 * 2 ** attempt, 8000);
      },
      staleTime: 60_000,
    },
    mutations: {
      // Never pause a privileged write and replay it after a reconnect or login.
      networkMode: "always",
      retry: 0,
    },
  },
});

onAdminBoundary(() => queryClient.clear());
