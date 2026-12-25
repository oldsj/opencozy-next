// Beside the app on this machine only: passes a call straight on to one of the app's objects.
export default {
  fetch(request, env) {
    const [, binding, name] = new URL(request.url).pathname.split("/");
    return env[binding].getByName(decodeURIComponent(name)).fetch("https://object/", request);
  },
};
