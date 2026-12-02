/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        slate: {
          850: '#151e2e',
        },
        solar: {
          dark: '#0B132B', // deep navy primary
          navy: '#0B132B',
          navyLight: '#1C2541',
          primary: '#0d9488', // teal-600
          primaryHover: '#0f766e', // teal-700
          accent: '#FFB703', // solar yellow
          yellow: '#FFB703',
          green: '#10b981', // emerald-500
          red: '#ef4444', // red-500
          orange: '#f97316', // orange-500
        },
        mrs: {
          navy: '#0B132B',
          navyLight: '#1C2541',
          yellow: '#FFB703',
          surface: '#FFFFFF',
        }
      },
      fontFamily: {
        sans: ['Inter', 'sans-serif'],
      }
    },
  },
  plugins: [],
}
