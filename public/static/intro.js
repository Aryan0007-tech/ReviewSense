const video = document.querySelector("#intro-video");
const motion = window.matchMedia("(prefers-reduced-motion: reduce)");

function updatePlayback() {
  if (motion.matches) {
    video.pause();
    return;
  }
  if (!video.hasAttribute("src")) video.src = video.dataset.src;
  video.muted = true;
  video.play().catch(() => { /* The poster stays visible if autoplay is unavailable. */ });
}
motion.addEventListener("change", updatePlayback);
updatePlayback();

if ("IntersectionObserver" in window && !motion.matches) {
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.isIntersecting) {
        entry.target.classList.remove("pending");
        observer.unobserve(entry.target);
      }
    }
  });
  for (const element of document.querySelectorAll("[data-reveal]")) {
    if (element.getBoundingClientRect().top >= window.innerHeight) {
      element.classList.add("pending");
      observer.observe(element);
    }
  }
}
