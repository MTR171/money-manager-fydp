/** @type {import('tailwindcss').Config} */
export default {
    darkMode: 'class',
    content: [
        "./index.html",
        "./src/**/*.{js,ts,jsx,tsx}",
    ],
    theme: {
        extend: {
            colors: {
                primary: {
                    50: '#e0f2f1',   // light teal (mint)
                    100: '#b2dfdb',  // mint
                    500: '#10b981', // emerald
                    600: '#0f9d58', // darker emerald
                    700: '#0c7a45', // deeper emerald
                    900: '#064e3b', // very dark emerald
                },
                accent: {
                    400: '#fbbf24', // light gold (amber 400)
                }
            }
        },
    },
    plugins: [],
}