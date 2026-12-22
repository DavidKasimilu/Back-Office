// Public values only. The online payment SECRET keys (sk_test..., sk_live...) never go in this repo: they are Supabase secrets.
export const VERSION = '0.07.0';
export const CONFIG = {
  SUPABASE_URL: 'https://nceblfeenegfzebeiivx.supabase.co',
  SUPABASE_ANON_KEY: 'sb_publishable_wc82l8uhVqffrUhY3-XTng_GtISnSLx',
  PAYSTACK_PUBLIC_KEY: {
    test: 'pk_test_f9bc53c6f5640bb20ca81bc3a9f827c82e232459',
    live: 'pk_live_985bff6bfce899d7dd2b48d8305bc54850f050b7',
  },
  DEFAULT_CURRENCY: 'KES',
  // where clients register and where they install the POS (used on the onboarding page)
  BACK_OFFICE_URL: 'https://quicksellke.com',
  POS_URL: 'https://quicksellpos.netlify.app',
};
