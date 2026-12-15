(function () {
  /** @type {{ label: string, href: string }[]} */
  var NAV_ITEMS = [
    { label: "STL 업로더", href: "https://shinhp3.github.io/eoulrimstudio-models/admin/" },
    { label: "포트폴리오", href: "https://shinhp3.github.io/eoulrimstudio-home-control/admin/" },
    { label: "계산기", href: "https://shinhp3.github.io/eoulrimstudio-records/" },
    { label: "인스타", href: "https://shinhp3.github.io/eoulrimstudio-insta/" },
  ];

  var BAR_HEIGHT = 44;

  function normalizePath(url) {
    var path = new URL(url, location.href).pathname.replace(/\/index\.html$/i, "/");
    if (!path.endsWith("/")) path += "/";
    return path;
  }

  function activeIndex() {
    var here = normalizePath(location.href);
    var best = -1;
    var bestLen = -1;
    for (var i = 0; i < NAV_ITEMS.length; i++) {
      var itemPath = normalizePath(NAV_ITEMS[i].href);
      if (here === itemPath || here.indexOf(itemPath) === 0) {
        if (itemPath.length > bestLen) {
          best = i;
          bestLen = itemPath.length;
        }
      }
    }
    return best;
  }

  function logoSrc() {
    var script = document.currentScript;
    if (script && script.src) return new URL("eoulrim-logo.png", script.src).href;
    return "https://shinhp3.github.io/eoulrimstudio-models/assets/eoulrim-logo.png";
  }

  function mount() {
    if (!document.body || document.getElementById("ernav")) return;

    var style = document.createElement("style");
    style.textContent = [
      ".ernav{position:fixed;top:0;left:0;right:0;z-index:120;height:44px;box-sizing:border-box;display:flex;align-items:center;gap:16px;padding:0 16px;background:#fff;border-bottom:1px solid #e5e7eb;font-family:inherit;line-height:1;}",
      ".ernav__logo{display:block;height:22px;width:auto;flex:0 0 auto;}",
      ".ernav__list{display:flex;align-items:center;gap:4px;min-width:0;margin:0;padding:0;list-style:none;}",
      ".ernav__link{display:inline-flex;align-items:center;justify-content:center;height:32px;padding:0 12px;border-radius:8px;color:#374151;font-size:14px;font-weight:500;line-height:1;text-decoration:none;white-space:nowrap;}",
      ".ernav__link:hover{background:#f3f4f6;color:#111827;}",
      ".ernav__link--current,.ernav__link--current:hover{background:#111827;color:#fff;font-weight:600;}",
      "@media (max-width:600px){",
      ".ernav{gap:0;padding:0 6px;}",
      ".ernav__logo{display:none;}",
      ".ernav__list{flex:1 1 auto;justify-content:space-between;gap:2px;}",
      ".ernav__link{flex:1 1 0;padding:0 4px;font-size:12px;}",
      "}",
    ].join("");
    document.head.appendChild(style);

    var bar = document.createElement("nav");
    bar.id = "ernav";
    bar.className = "ernav";
    bar.setAttribute("aria-label", "관리 도구");

    var logo = document.createElement("img");
    logo.className = "ernav__logo";
    logo.src = logoSrc();
    logo.alt = "EOUL,RIM";
    logo.height = 22;
    bar.appendChild(logo);

    var list = document.createElement("ul");
    list.className = "ernav__list";
    var current = activeIndex();
    for (var i = 0; i < NAV_ITEMS.length; i++) {
      var item = document.createElement("li");
      var link = document.createElement("a");
      link.className = "ernav__link" + (i === current ? " ernav__link--current" : "");
      link.href = NAV_ITEMS[i].href;
      link.textContent = NAV_ITEMS[i].label;
      if (i === current) link.setAttribute("aria-current", "page");
      item.appendChild(link);
      list.appendChild(item);
    }
    bar.appendChild(list);

    document.body.insertBefore(bar, document.body.firstChild);
    var paddingTop = parseFloat(getComputedStyle(document.body).paddingTop) || 0;
    document.body.style.paddingTop = (paddingTop + BAR_HEIGHT) + "px";
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mount);
  } else {
    mount();
  }
})();
