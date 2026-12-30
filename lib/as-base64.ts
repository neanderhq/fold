export const asBase64 = (file: Blob) => new Promise<string>((done, fail) => {
  const reader = new FileReader();
  reader.onload = () => done(String(reader.result).split(",")[1]);
  reader.onerror = () => fail(new Error("This file couldn’t be read. Try again."));
  reader.readAsDataURL(file);
});
