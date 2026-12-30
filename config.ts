
import { Recipe } from './types';

export const config = {
  pinnedTags: ["Dinner", "Healthy", "Quick"],
  sampleRecipes: [] as Recipe[], // Default recipes have been moved to D1 Database
  // Live Cloudflare Worker URL for native mobile builds (Capacitor / Android) and copies of the site hosted elsewhere.
  // Update this string if you buy a custom domain. A copy running on localhost always uses its own local server.
  defaultBackendUrl: "https://mykitchen.abodybahjat.workers.dev"
};
