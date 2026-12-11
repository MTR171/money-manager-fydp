/** @type {import('tailwindcss').Config} */
export default {
    darkMode: 'class',
    content: [
        "./index.html",
        "./src/**/*.{js,ts,jsx,tsx}",
    ],
    theme: {
        extend: {
            fontFamily: {
                sans: ['Inter', 'Noto Sans Bengali', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'Roboto', 'sans-serif'],
                mono: ['JetBrains Mono', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
            },
            colors: {
                primary: {
                    50: '#ecfdf5',
                    100: '#d1fae5',
                    200: '#a7f3d0',
                    300: '#6ee7b7',
                    400: '#34d399',
                    500: '#09b279',
                    600: '#059669',
                    700: '#047857',
                    800: '#065f46',
                    900: '#064e3b',
                },
                mint: {
                    50: '#f3faf6',
                    100: '#dff5ea',
                    200: '#b7ebd1',
                    300: '#8de0b8',
                    400: '#5fd19d',
                },
                gold: {
                    50: '#fffbeb',
                    100: '#fef3c7',
                    200: '#fde68a',
                    300: '#fcd34d',
                    400: '#f5be41',
                    500: '#e9af31',
                    600: '#d97706',
                },
                forest: {
                    800: '#172e23',
                    900: '#102119',
                    950: '#091410',
                },
                accent: {
                    400: '#f5be41',
                    500: '#e9af31',
                }
            }
        },
    },
    plugins: [],
}