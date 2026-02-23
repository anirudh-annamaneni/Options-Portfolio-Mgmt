import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App.jsx";
import ApiPlayground from "./ApiPlayground.jsx";
import "./styles.css";

const pathname = window.location.pathname.replace(/\/+$/, "") || "/";
const isApiPlaygroundRoute = pathname === "/api";
const RootComponent = isApiPlaygroundRoute ? ApiPlayground : App;

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <RootComponent />
  </React.StrictMode>
);
