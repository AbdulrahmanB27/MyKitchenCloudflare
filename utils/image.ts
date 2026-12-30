const MAX_SIZE = 1200;

export interface PreparedImage {
    blob: Blob; // For uploading
    previewUrl: string; // For showing right away
}

// Shrinks a photo and saves it as JPEG, so uploads stay small and the server gets a type it accepts
export const prepareImage = (file: Blob): Promise<PreparedImage> => new Promise((resolve, reject) => {
    const sourceUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onerror = () => {
        URL.revokeObjectURL(sourceUrl);
        reject(new Error("This photo can't be opened. Try a JPEG or PNG."));
    };
    img.onload = () => {
        URL.revokeObjectURL(sourceUrl);
        const scale = Math.min(1, MAX_SIZE / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext('2d');
        if (!ctx) return reject(new Error("This photo can't be prepared on this device."));
        ctx.fillStyle = '#fff'; // JPEG has no see-through parts, and they'd turn black
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        canvas.toBlob(blob => {
            if (blob) resolve({ blob, previewUrl: canvas.toDataURL('image/jpeg', 0.85) });
            else reject(new Error("This photo can't be prepared on this device."));
        }, 'image/jpeg', 0.85);
    };
    img.src = sourceUrl;
});
