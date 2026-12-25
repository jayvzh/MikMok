import { Router } from "express";
import { z } from "zod";

import { userCollectionsService } from "../services/library/collections.js";
import { sendSuccess } from "../utils/http.js";

export const categoriesRouter = Router();
export const favoriteFoldersRouter = Router();

const nameSchema = z.object({ name: z.string() });

categoriesRouter.get("/", (_request, response) => {
  sendSuccess(response, userCollectionsService.listCategories());
});

categoriesRouter.post("/", (request, response) => {
  const { name } = nameSchema.parse(request.body);
  sendSuccess(response, userCollectionsService.createCategory(name), undefined, 201);
});

categoriesRouter.patch("/:id", (request, response) => {
  const { name } = nameSchema.parse(request.body);
  sendSuccess(response, userCollectionsService.renameCategory(request.params.id, name));
});

categoriesRouter.delete("/:id", (request, response) => {
  userCollectionsService.deleteCategory(request.params.id);
  sendSuccess(response, { deleted: true });
});

favoriteFoldersRouter.get("/", (_request, response) => {
  sendSuccess(response, userCollectionsService.listFavoriteFolders());
});

favoriteFoldersRouter.post("/", (request, response) => {
  const { name } = nameSchema.parse(request.body);
  sendSuccess(response, userCollectionsService.createFavoriteFolder(name), undefined, 201);
});

favoriteFoldersRouter.patch("/:id", (request, response) => {
  const { name } = nameSchema.parse(request.body);
  sendSuccess(response, userCollectionsService.renameFavoriteFolder(request.params.id, name));
});

favoriteFoldersRouter.delete("/:id", (request, response) => {
  userCollectionsService.deleteFavoriteFolder(request.params.id);
  sendSuccess(response, { deleted: true });
});

favoriteFoldersRouter.put("/:id/items/:videoId", (request, response) => {
  userCollectionsService.addFavoriteFolderItem(request.params.id, request.params.videoId);
  sendSuccess(response, { folderId: request.params.id, videoId: request.params.videoId });
});

favoriteFoldersRouter.delete("/:id/items/:videoId", (request, response) => {
  userCollectionsService.removeFavoriteFolderItem(request.params.id, request.params.videoId);
  sendSuccess(response, { folderId: request.params.id, videoId: request.params.videoId });
});
