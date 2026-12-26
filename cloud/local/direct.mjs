// Beside the app on this machine only: passes a call straight on to one of the app's objects, as it is. A GET is
// for the object's ID, which its calls are signed for.
export default {
  fetch(request, env) {
    const [, binding, name] = new URL(request.url).pathname.split("/");
    const object = env[binding].getByName(decodeURIComponent(name));
    return request.method === "GET" ? new Response(String(object.id)) : object.fetch("https://object/", request);
  },
};
